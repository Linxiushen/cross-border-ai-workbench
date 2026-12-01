import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { JobQueueService } from '../queue/job-queue.service';
import { AmazonAdapter } from './adapters/amazon.adapter';
import { ShopifyAdapter } from './adapters/shopify.adapter';
import { TikTokAdapter } from './adapters/tiktok.adapter';
import { ChannelAdapter, MasterProduct, PUBLISHING_UNAVAILABLE } from './adapters/types';
import { CreatePublishProductDto } from './dto/publish.dto';

const QUEUE = 'listing-publish';
interface PublishJobPayload { targetId: string; tenantId: string }

/** Prepare and export channel payloads. External publishing is fail-closed until implemented. */
@Injectable()
export class PublishService implements OnModuleInit {
  private readonly adapters = new Map<string, ChannelAdapter>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueueService,
    amazon: AmazonAdapter,
    shopify: ShopifyAdapter,
    tiktok: TikTokAdapter,
  ) {
    [amazon, shopify, tiktok].forEach((adapter) => this.adapters.set(adapter.channel, adapter));
  }

  async onModuleInit() {
    // Targets left queued by older builds must not remain apparently in-flight forever.
    await this.prisma.publishTarget.updateMany({
      where: { channel: { in: ['amazon', 'shopify', 'tiktok'] }, status: { in: ['queued', 'publishing'] } },
      data: { status: 'failed', publishError: PUBLISHING_UNAVAILABLE, externalId: null, externalUrl: null, publishedAt: null },
    });
    this.queue.registerWorker(QUEUE, this.handlePublish.bind(this), { pollMs: 1500, batchSize: 3 });
  }

  createProduct(tenantId: string, userId: string, input: CreatePublishProductDto) {
    return this.prisma.publishProduct.create({
      data: {
        tenantId, userId, sku: input.sku, title: input.title, description: input.description,
        bulletPoints: input.bulletPoints ?? [], priceCents: input.priceCents,
        currency: input.currency ?? 'USD', quantity: input.quantity ?? 0,
        brand: input.brand, category: input.category, images: input.images ?? [],
        attributes: (input.attributes ?? {}) as any,
      },
    });
  }

  async listProducts(tenantId: string) {
    const products = await this.prisma.publishProduct.findMany({
      where: { tenantId }, include: { targets: true }, orderBy: { createdAt: 'desc' }, take: 100,
    });
    return products.map((product) => this.presentProduct(product));
  }

  async getProduct(tenantId: string, id: string) {
    const product = await this.prisma.publishProduct.findUnique({ where: { id }, include: { targets: true } });
    if (!product || product.tenantId !== tenantId) throw new NotFoundException();
    return this.presentProduct(product);
  }

  async addTarget(tenantId: string, productId: string, channel: string) {
    this.adapterFor(channel);
    const product = await this.getProduct(tenantId, productId);
    return this.prisma.publishTarget.upsert({
      where: { productId_channel: { productId: product.id, channel: channel as any } },
      create: { productId: product.id, tenantId, channel: channel as any, status: 'draft', validationErrors: [] },
      update: {},
    });
  }

  async validateTarget(tenantId: string, targetId: string) {
    const target = await this.getTarget(tenantId, targetId);
    const adapter = this.adapterFor(target.channel);
    const validation = adapter.validate(toMaster(target.product));
    const channelPayload = validation.ok ? adapter.transform(toMaster(target.product)) : null;
    await this.prisma.publishTarget.update({
      where: { id: target.id },
      data: {
        // Validation is preparation, never a request to enqueue or publish.
        status: validation.ok ? 'draft' : 'failed',
        validationErrors: [...validation.errors, ...validation.warnings.map((warning) => `warning: ${warning}`)],
        channelPayload: channelPayload as any,
        publishError: null,
      },
    });
    return { ...validation, channelPayload, capability: adapter.capability(), validationScope: 'local-format' as const };
  }

  async exportTarget(tenantId: string, targetId: string) {
    const validation = await this.validateTarget(tenantId, targetId);
    if (!validation.ok) throw new BadRequestException({ message: '本地格式校验失败，无法导出', errors: validation.errors });
    return { channelPayload: validation.channelPayload, warnings: validation.warnings, capability: validation.capability, externallyPublished: false };
  }

  async publishTarget(tenantId: string, targetId: string): Promise<never> {
    const target = await this.getTarget(tenantId, targetId);
    throw new BadRequestException({ code: 'PUBLISHING_UNAVAILABLE', message: PUBLISHING_UNAVAILABLE, capability: this.adapterFor(target.channel).capability(), queued: false });
  }

  async publishAll(tenantId: string, productId: string): Promise<never> {
    const product = await this.getProduct(tenantId, productId);
    throw new BadRequestException({
      code: 'PUBLISHING_UNAVAILABLE', message: PUBLISHING_UNAVAILABLE,
      queued: false,
      results: product.targets.map((target) => ({ channel: target.channel, ok: false, queued: false, errors: [PUBLISHING_UNAVAILABLE] })),
    });
  }

  private async getTarget(tenantId: string, targetId: string) {
    const target = await this.prisma.publishTarget.findUnique({ where: { id: targetId }, include: { product: true } });
    if (!target || target.tenantId !== tenantId || target.product.tenantId !== tenantId) throw new NotFoundException();
    return target;
  }

  private adapterFor(channel: string): ChannelAdapter {
    const adapter = this.adapters.get(channel);
    if (!adapter) throw new BadRequestException(`unsupported channel: ${channel}`);
    return adapter;
  }

  /** Even jobs created by an older build cannot call a placeholder provider or fabricate success. */
  private async handlePublish(payload: PublishJobPayload): Promise<never> {
    const target = await this.getTarget(payload.tenantId, payload.targetId);
    await this.prisma.publishTarget.update({
      where: { id: target.id },
      data: { status: 'failed', publishError: PUBLISHING_UNAVAILABLE, externalId: null, externalUrl: null, publishedAt: null },
    });
    throw new Error(PUBLISHING_UNAVAILABLE);
  }

  supportedChannels() {
    return Array.from(this.adapters.values()).map((adapter) => adapter.capability());
  }

  private presentProduct<T extends { targets: any[] }>(product: T): T {
    return {
      ...product,
      targets: product.targets.map((target) => target.status === 'published' && this.adapters.has(target.channel)
        ? { ...target, status: 'failed', legacyStatus: 'published', externalId: null, externalUrl: null, publishedAt: null,
            publishError: '历史发布记录未经过平台确认，请导出资料后到真实店铺核实。', externallyPublished: false }
        : { ...target, externallyPublished: false }),
    };
  }
}

function toMaster(product: any): MasterProduct {
  return {
    sku: product.sku, title: product.title, description: product.description,
    bulletPoints: product.bulletPoints ?? [], priceCents: product.priceCents,
    currency: product.currency, quantity: product.quantity, brand: product.brand,
    category: product.category, images: product.images ?? [], attributes: product.attributes ?? {},
  };
}
