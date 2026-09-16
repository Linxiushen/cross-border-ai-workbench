import { Injectable, Logger, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { JobQueueService } from '../queue/job-queue.service';
import { AmazonAdapter } from './adapters/amazon.adapter';
import { ShopifyAdapter } from './adapters/shopify.adapter';
import { TikTokAdapter } from './adapters/tiktok.adapter';
import { ChannelAdapter, MasterProduct } from './adapters/types';

const QUEUE = 'listing-publish';

interface PublishJobPayload {
  targetId: string;
  tenantId: string;
}

/**
 * 多渠道发布服务 —— master product → 适配 → 异步发布 → 状态回写.
 *
 * 流程:
 *   1. createProduct() 建 master product
 *   2. addTarget(channel) 建 PublishTarget(draft)
 *   3. validateTarget() 跑 adapter.validate + transform → 存 channelPayload + 校验错误
 *   4. publishTarget() validate 通过则 enqueue → worker 调 adapter.publish → 回写 externalId
 *   5. publishAll() 一键发所有 channel
 */
@Injectable()
export class PublishService implements OnModuleInit {
  private readonly logger = new Logger(PublishService.name);
  private readonly adapters = new Map<string, ChannelAdapter>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueueService,
    private readonly amazon: AmazonAdapter,
    private readonly shopify: ShopifyAdapter,
    private readonly tiktok: TikTokAdapter,
  ) {
    [amazon, shopify, tiktok].forEach((a) => this.adapters.set(a.channel, a));
  }

  onModuleInit() {
    this.queue.registerWorker(QUEUE, this.handlePublish.bind(this), { pollMs: 1500, batchSize: 3 });
  }

  // ─── master product CRUD ───

  async createProduct(input: { tenantId: string; userId?: string; sku: string; title: string; description: string; bulletPoints?: string[]; priceCents: number; currency?: string; quantity?: number; brand?: string; category?: string; images?: string[]; attributes?: any }) {
    return this.prisma.publishProduct.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        sku: input.sku,
        title: input.title,
        description: input.description,
        bulletPoints: input.bulletPoints ?? [],
        priceCents: input.priceCents,
        currency: input.currency ?? 'USD',
        quantity: input.quantity ?? 0,
        brand: input.brand,
        category: input.category,
        images: input.images ?? [],
        attributes: input.attributes ?? {},
      },
    });
  }

  listProducts(tenantId: string) {
    return this.prisma.publishProduct.findMany({
      where: { tenantId },
      include: { targets: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async getProduct(tenantId: string, id: string) {
    const p = await this.prisma.publishProduct.findUnique({ where: { id }, include: { targets: true } });
    if (!p || p.tenantId !== tenantId) throw new NotFoundException();
    return p;
  }

  // ─── targets ───

  async addTarget(tenantId: string, productId: string, channel: string) {
    if (!this.adapters.has(channel)) throw new BadRequestException(`unsupported channel: ${channel}`);
    const product = await this.getProduct(tenantId, productId);
    return this.prisma.publishTarget.upsert({
      where: { productId_channel: { productId: product.id, channel: channel as any } as any },
      create: { productId: product.id, tenantId, channel: channel as any, status: 'draft', validationErrors: [] },
      update: {},
    });
  }

  /** 跑 validate + transform，把结果写回 target */
  async validateTarget(tenantId: string, targetId: string) {
    const target = await this.prisma.publishTarget.findUnique({ where: { id: targetId }, include: { product: true } });
    if (!target || target.tenantId !== tenantId) throw new NotFoundException();
    const adapter = this.adapters.get(target.channel)!;
    const master = toMaster(target.product);
    const v = adapter.validate(master);
    const payload = v.ok ? adapter.transform(master) : null;
    await this.prisma.publishTarget.update({
      where: { id: targetId },
      data: {
        status: v.ok ? 'queued' : 'failed',
        validationErrors: [...v.errors, ...v.warnings.map((w) => `warning: ${w}`)],
        channelPayload: payload as any,
      },
    });
    return { ok: v.ok, errors: v.errors, warnings: v.warnings };
  }

  /** validate 通过后入队发布 */
  async publishTarget(tenantId: string, targetId: string) {
    const v = await this.validateTarget(tenantId, targetId);
    if (!v.ok) throw new BadRequestException({ message: 'validation failed', errors: v.errors });
    await this.queue.enqueue(QUEUE, { targetId, tenantId } satisfies PublishJobPayload, { maxAttempts: 3, priority: 50 });
    await this.prisma.publishTarget.update({ where: { id: targetId }, data: { status: 'queued' } });
    return { queued: true };
  }

  /** 一键发所有 channel */
  async publishAll(tenantId: string, productId: string) {
    const product = await this.getProduct(tenantId, productId);
    const results: Array<{ channel: string; ok: boolean; errors?: string[] }> = [];
    for (const target of product.targets) {
      try {
        const v = await this.validateTarget(tenantId, target.id);
        if (v.ok) {
          await this.queue.enqueue(QUEUE, { targetId: target.id, tenantId } satisfies PublishJobPayload, { maxAttempts: 3 });
          await this.prisma.publishTarget.update({ where: { id: target.id }, data: { status: 'queued' } });
          results.push({ channel: target.channel, ok: true });
        } else {
          results.push({ channel: target.channel, ok: false, errors: v.errors });
        }
      } catch (e: any) {
        results.push({ channel: target.channel, ok: false, errors: [e.message] });
      }
    }
    return { results };
  }

  // ─── worker ───

  private async handlePublish(payload: PublishJobPayload): Promise<void> {
    const target = await this.prisma.publishTarget.findUnique({ where: { id: payload.targetId } });
    if (!target) return;
    const adapter = this.adapters.get(target.channel);
    if (!adapter) return;

    await this.prisma.publishTarget.update({
      where: { id: target.id },
      data: { status: 'publishing', attempts: { increment: 1 } },
    });

    try {
      const creds = await this.resolveCreds(payload.tenantId, target.channel);
      const result = await adapter.publish((target.channelPayload as any) ?? {}, creds);
      await this.prisma.publishTarget.update({
        where: { id: target.id },
        data: {
          status: 'published',
          externalId: result.externalId,
          externalUrl: result.externalUrl,
          publishedAt: new Date(),
          publishError: null,
        },
      });
      this.logger.log(`published ${target.channel} target=${target.id} → ${result.externalId}`);
    } catch (e: any) {
      await this.prisma.publishTarget.update({
        where: { id: target.id },
        data: { status: 'failed', publishError: e.message?.slice(0, 1000) },
      });
      throw e; // job_queue 退避重试
    }
  }

  /** 解析渠道凭据 —— 生产从 SellerAccount / AmazonAccount / Shopify token 表取 */
  private async resolveCreds(tenantId: string, channel: string): Promise<Record<string, any>> {
    if (channel === 'amazon') {
      const acct = await this.prisma.amazonAccount.findFirst({ where: { tenantId } });
      return acct ? { refreshToken: acct.refreshToken, region: acct.region, sellerId: acct.sellerId } : {};
    }
    // shopify / tiktok 凭据表生产再建；这里返回占位（adapter mock 不依赖）
    return { tenantId, channel };
  }

  /** 支持的渠道 catalog（前端渲染用） */
  supportedChannels(): string[] {
    return Array.from(this.adapters.keys());
  }
}

function toMaster(p: any): MasterProduct {
  return {
    sku: p.sku,
    title: p.title,
    description: p.description,
    bulletPoints: p.bulletPoints ?? [],
    priceCents: p.priceCents,
    currency: p.currency,
    quantity: p.quantity,
    brand: p.brand,
    category: p.category,
    images: p.images ?? [],
    attributes: p.attributes ?? {},
  };
}
