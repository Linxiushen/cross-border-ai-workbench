import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { InfoSource, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { CreateInformationDto, PreviewInformationDto, UpdateInformationDto } from './information.dto';
import { InformationFetchService } from './information-fetch.service';
import { informationUrl, plainText, sourceUrl, type InformationEntry } from './feed-parser';

const REFRESH_MS = 20 * 60_000;
const SOURCE_LIMIT = 12;
export const INFORMATION_PRESETS = [
  { name: 'Hugging Face · 开源模型', url: 'https://huggingface.co/blog/feed.xml', kind: 'feed', description: '模型、数据集和开源实践；内容语言由来源决定。' },
  { name: 'LiteLLM · 网关更新', url: 'https://github.com/BerriAI/litellm/releases.atom', kind: 'feed', description: '模型网关版本与适配变更。' },
  { name: 'OpenAI · 官方动态', url: 'https://openai.com/news/rss.xml', kind: 'feed', description: '产品与研究动态；可用性以来源实际响应为准。' },
] as const;

@Injectable()
export class InformationService {
  private readonly logger = new Logger(InformationService.name);
  private refreshing = false;
  constructor(private readonly prisma: PrismaService, private readonly fetcher: InformationFetchService, private readonly http: GatewayHttpService) {}

  async list(tenantId: string, userId: string) {
    const [rows, manager] = await Promise.all([
      this.prisma.infoSource.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' }, take: SOURCE_LIMIT }),
      this.isManager(tenantId, userId),
    ]);
    return { sources: rows.map(publicSource), canManage: manager, refreshMinutes: REFRESH_MS / 60_000, sourceLimit: SOURCE_LIMIT };
  }

  async digest(tenantId: string) {
    const rows = await this.prisma.infoSource.findMany({ where: { tenantId, enabled: true, inOpening: true }, orderBy: { createdAt: 'asc' }, take: SOURCE_LIMIT });
    const seen = new Set<string>();
    const items = rows.flatMap((source) => cachedEntries(source).map((item) => ({ ...item, sourceId: source.id, sourceName: source.name, sourceKind: source.kind, fetchedAt: source.lastFetchedAt?.toISOString() ?? null, stale: Boolean(source.lastError) })) )
      .sort((a, b) => (b.publishedAt ? Date.parse(b.publishedAt) : 0) - (a.publishedAt ? Date.parse(a.publishedAt) : 0))
      .filter((item) => { if (seen.has(item.url)) return false; seen.add(item.url); return true; }).slice(0, 30);
    return { items, sourceCount: rows.length, failedSources: rows.filter((row) => row.lastError).length };
  }

  async preview(tenantId: string, userId: string, dto: PreviewInformationDto) {
    await this.assertManager(tenantId, userId);
    const url = sourceUrl(dto.url.trim());
    const parsed = new URL(url);
    this.http.validateUrl(`${parsed.origin}${parsed.pathname}`, true);
    if (dto.kind !== 'feed') return {
      url, title: parsed.hostname, entries: [{ id: randomUUID(), title: parsed.hostname, summary: dto.kind === 'link' ? '打开来源查看内容。' : '点击播放公开媒体；可用性取决于来源的访问与播放权限。', url, publishedAt: null, ...(dto.kind === 'video' || dto.kind === 'audio' ? { mediaUrl: url, mediaKind: dto.kind } : {}) } satisfies InformationEntry],
      etag: null, lastModified: null,
    };
    try { return await this.fetcher.fetch(url); }
    catch (error) { throw new BadRequestException(safeError(error)); }
  }

  async create(tenantId: string, userId: string, dto: CreateInformationDto) {
    const preview = await this.preview(tenantId, userId, dto);
    const name = dto.name?.trim() || preview.title.slice(0, 80);
    if (!name || name.length > 80) throw new BadRequestException('来源名称应为 1–80 个字符');
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
        if (await tx.infoSource.count({ where: { tenantId } }) >= SOURCE_LIMIT) throw new BadRequestException(`每个工作空间最多配置 ${SOURCE_LIMIT} 个来源`);
        return tx.infoSource.create({ data: { tenantId, createdBy: userId, name, url: preview.url, kind: dto.kind, inOpening: dto.inOpening ?? true,
          snapshot: preview.entries as unknown as Prisma.InputJsonValue, feedTitle: preview.title, etag: preview.etag, lastModified: preview.lastModified,
          lastFetchedAt: dto.kind === 'feed' ? new Date() : null, nextRefreshAt: new Date(Date.now() + REFRESH_MS) } });
      });
      return publicSource(row);
    } catch (error: any) { if (error?.code === 'P2002') throw new ConflictException('已添加这个来源，请在现有来源上刷新或修改配置'); throw error; }
  }

  async update(tenantId: string, userId: string, id: string, dto: UpdateInformationDto) {
    await this.assertManager(tenantId, userId);
    await this.require(tenantId, id);
    if (dto.name !== undefined && !dto.name.trim()) throw new BadRequestException('来源名称不能为空');
    const changed = await this.prisma.infoSource.updateMany({ where: { id, tenantId }, data: {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      ...(dto.inOpening !== undefined ? { inOpening: dto.inOpening } : {}), configVersion: { increment: 1 }, refreshToken: null, refreshLeaseUntil: null,
    } });
    if (!changed.count) throw new NotFoundException('来源不存在');
    return publicSource(await this.require(tenantId, id));
  }

  async remove(tenantId: string, userId: string, id: string) {
    await this.assertManager(tenantId, userId);
    const removed = await this.prisma.infoSource.deleteMany({ where: { id, tenantId } });
    if (!removed.count) throw new NotFoundException('来源不存在');
    return { deleted: true };
  }

  async refresh(tenantId: string, userId: string, id: string) {
    await this.assertManager(tenantId, userId);
    const row = await this.require(tenantId, id);
    if (!row.enabled) throw new BadRequestException('请先启用来源');
    if (row.kind !== 'feed') return publicSource(row);
    if (row.lastFetchedAt && Date.now() - row.lastFetchedAt.getTime() < 30_000) return publicSource(row);
    await this.refreshRow(row);
    return publicSource(await this.require(tenantId, id));
  }

  @Interval(60_000)
  async refreshDue() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const now = new Date();
      const rows = await this.prisma.infoSource.findMany({ where: { enabled: true, kind: 'feed', nextRefreshAt: { lte: now }, OR: [{ refreshLeaseUntil: null }, { refreshLeaseUntil: { lte: now } }] }, orderBy: { nextRefreshAt: 'asc' }, take: 20 });
      for (let index = 0; index < rows.length; index += 2) await Promise.all(rows.slice(index, index + 2).map((row) => this.refreshRow(row)));
    } catch { this.logger.warn('Information refresh unavailable; will retry next interval'); }
    finally { this.refreshing = false; }
  }

  private async refreshRow(row: InfoSource) {
    const token = randomUUID();
    const now = new Date();
    const claim = await this.prisma.infoSource.updateMany({ where: { id: row.id, tenantId: row.tenantId, enabled: true, configVersion: row.configVersion,
      lastFetchedAt: row.lastFetchedAt, nextRefreshAt: row.nextRefreshAt,
      OR: [{ refreshLeaseUntil: null }, { refreshLeaseUntil: { lte: now } }] }, data: { refreshToken: token, refreshLeaseUntil: new Date(now.getTime() + 60_000) } });
    if (!claim.count) return;
    const where = { id: row.id, tenantId: row.tenantId, configVersion: row.configVersion, refreshToken: token };
    try {
      const result = await this.fetcher.fetch(row.url, { etag: row.etag, lastModified: row.lastModified });
      await this.prisma.infoSource.updateMany({ where, data: { ...(!result.notModified ? { snapshot: result.entries as unknown as Prisma.InputJsonValue, feedTitle: result.title } : {}), etag: result.etag, lastModified: result.lastModified,
        lastFetchedAt: new Date(), nextRefreshAt: new Date(Date.now() + REFRESH_MS), lastError: null, refreshToken: null, refreshLeaseUntil: null } });
    } catch (error) {
      await this.prisma.infoSource.updateMany({ where, data: { lastError: safeError(error), nextRefreshAt: new Date(Date.now() + REFRESH_MS), refreshToken: null, refreshLeaseUntil: null } });
    }
  }

  private async require(tenantId: string, id: string) {
    const row = await this.prisma.infoSource.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('来源不存在');
    return row;
  }
  private async isManager(tenantId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { role: true } });
    return Boolean(membership && ['owner', 'admin'].includes(membership.role));
  }
  private async assertManager(tenantId: string, userId: string) { if (!await this.isManager(tenantId, userId)) throw new ForbiddenException('只有工作空间管理员可以配置来源'); }
}

function safeError(error: unknown): string {
  // Never infer safety from a translated substring in an arbitrary exception.
  const messages = new Set([
    '来源内容超过 2 MB 限制', '来源 JSON 无法解析', '请提供 JSON Feed 1 或 1.1 格式的地址',
    '不接受含 DTD 或自定义实体的 XML', '来源 XML 无法解析', '未识别到 RSS、Atom 或 JSON Feed；请填写订阅地址',
    '来源返回空内容', '网页没有声明订阅源。请提供 RSS / Atom / JSON Feed，或选择链接卡片',
  ]);
  if (error instanceof Error && (messages.has(error.message) || /^来源暂不可用（HTTP [1-5]\d\d）$/.test(error.message))) return error.message;
  return '来源连接失败，请检查公开订阅 URL、访问权限及是否发生跳转；原有内容已保留';
}
function cachedEntries(row: InfoSource): InformationEntry[] {
  if (!Array.isArray(row.snapshot)) return [];
  return row.snapshot.slice(0, 30).flatMap((raw): InformationEntry[] => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const item = raw as any;
    try {
      const url = informationUrl(item.url);
      const mediaUrl = item.mediaUrl ? informationUrl(item.mediaUrl) : undefined;
      const validDate = typeof item.publishedAt === 'string' && Number.isFinite(Date.parse(item.publishedAt));
      return [{ id: typeof item.id === 'string' ? item.id.slice(0, 100) : url, title: plainText(item.title, 200), summary: plainText(item.summary, 600), url, publishedAt: validDate ? new Date(item.publishedAt).toISOString() : null,
        ...(mediaUrl && ['audio', 'video'].includes(item.mediaKind) ? { mediaUrl, mediaKind: item.mediaKind } : {}) }];
    } catch { return []; }
  });
}
function publicSource(row: InfoSource) {
  return { id: row.id, name: row.name, url: row.url, kind: row.kind, enabled: row.enabled, inOpening: row.inOpening, title: row.feedTitle, items: cachedEntries(row),
    lastFetchedAt: row.lastFetchedAt?.toISOString() ?? null, lastError: row.lastError, refreshing: Boolean(row.refreshToken && row.refreshLeaseUntil && row.refreshLeaseUntil > new Date()), createdAt: row.createdAt.toISOString() };
}
