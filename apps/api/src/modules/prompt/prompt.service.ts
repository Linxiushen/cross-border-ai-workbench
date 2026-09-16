import { Injectable, Logger, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';

const CACHE_TTL_MS = 30_000;

/**
 * PromptService —— 版本化 prompt + canary rollout.
 *
 * resolve(key, subject) 决策:
 *   1. 没有 active version → throw（不允许 hardcoded fallback；prompt 必须显式登记）
 *   2. 有 active 但没 canary → 返 active
 *   3. 有 active + canary: FNV-1a hash(canaryKey:subject) % 100 < canaryPct → canary，否则 active
 *
 * 这跟 FeatureFlag 算法一致 —— 同一 subject 在 canaryPct 不变时永远走同一版本，
 * 保证用户体验稳定（不会同一对话上下文里随机切换 prompt）。
 *
 * 缓存: (key) → resolved versions，30s 内存缓存避免热路径打 DB。
 */
@Injectable()
export class PromptService {
  private readonly logger = new Logger(PromptService.name);
  // key → { active, canary | null, cachedAt }
  private cache = new Map<string, { active: any; canary: any | null; cachedAt: number }>();

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /**
   * 拿当前 subject 应该用的 prompt body。
   * 缺失 active 时若 fallback 提供，返回 fallback（避免硬挂死）；否则 throw。
   */
  async resolve(
    key: string,
    subject: { tenantId?: string; userId?: string } = {},
    fallback?: string,
  ): Promise<{ body: string; version: number | null; channel: 'active' | 'canary' | 'fallback' }> {
    const versions = await this.loadVersions(key);
    if (!versions.active && !fallback) {
      throw new BadRequestException(`No active prompt for key '${key}'. Use POST /admin/prompts to register one.`);
    }
    if (!versions.active && fallback) {
      return { body: fallback, version: null, channel: 'fallback' };
    }

    const canary = versions.canary;
    if (canary && canary.canaryPct > 0) {
      const subjectKey = subject.userId ?? subject.tenantId ?? 'anonymous';
      const bucket = fnv1a(`prompt:${key}:${subjectKey}`) % 100;
      if (bucket < canary.canaryPct) {
        return { body: canary.body, version: canary.version, channel: 'canary' };
      }
    }
    return { body: versions.active.body, version: versions.active.version, channel: 'active' };
  }

  private async loadVersions(key: string) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.cachedAt < CACHE_TTL_MS) return hit;
    if (!this.prisma) return { active: null, canary: null, cachedAt: Date.now() };
    const rows = await this.prisma.promptVersion.findMany({
      where: { key, status: { in: ['active', 'canary'] } },
    });
    const active = rows.find((r) => r.status === 'active') ?? null;
    const canary = rows.find((r) => r.status === 'canary') ?? null;
    const value = { active, canary, cachedAt: Date.now() };
    this.cache.set(key, value);
    return value;
  }

  /** ops: 强制清缓存（改完立即生效不用等 30s） */
  invalidate(key?: string) {
    if (key) this.cache.delete(key);
    else this.cache.clear();
  }

  // ─── CRUD for prompts ───

  async list(key?: string) {
    if (!this.prisma) return [];
    return this.prisma.promptVersion.findMany({
      where: key ? { key } : {},
      orderBy: [{ key: 'asc' }, { version: 'desc' }],
      take: 500,
    });
  }

  /** 创建新版本 —— 自动 version+1；默认 archived，需要 promote 才能上线 */
  async createVersion(input: {
    key: string;
    body: string;
    description?: string;
    createdBy?: string;
  }) {
    if (!this.prisma) throw new Error('prisma not available');
    if (!input.body || input.body.length < 10) throw new BadRequestException('body too short');
    const latest = await this.prisma.promptVersion.findFirst({
      where: { key: input.key },
      orderBy: { version: 'desc' },
    });
    const version = (latest?.version ?? 0) + 1;
    const row = await this.prisma.promptVersion.create({
      data: {
        key: input.key,
        version,
        body: input.body,
        description: input.description ?? null,
        status: 'archived',
        createdBy: input.createdBy ?? null,
      },
    });
    this.invalidate(input.key);
    return row;
  }

  /**
   * 把某 version 提升为 active —— 当前 active 自动降为 archived。
   * 这是"立即全量上线"，建议先走 canary。
   */
  async promoteToActive(id: string) {
    if (!this.prisma) throw new Error('prisma not available');
    const v = await this.prisma.promptVersion.findUnique({ where: { id } });
    if (!v) throw new NotFoundException();
    return this.prisma.$transaction(async (tx) => {
      await tx.promptVersion.updateMany({
        where: { key: v.key, status: 'active' },
        data: { status: 'archived' },
      });
      const updated = await tx.promptVersion.update({
        where: { id },
        data: { status: 'active', canaryPct: 0 },
      });
      this.invalidate(v.key);
      return updated;
    });
  }

  /**
   * 把某 version 设为 canary + 给定流量比例 (0..100)。
   * 同 key 只能有一个 canary；若已有，旧的转回 archived。
   */
  async setCanary(id: string, pct: number) {
    if (!this.prisma) throw new Error('prisma not available');
    if (pct < 0 || pct > 100) throw new BadRequestException('pct must be 0..100');
    const v = await this.prisma.promptVersion.findUnique({ where: { id } });
    if (!v) throw new NotFoundException();
    return this.prisma.$transaction(async (tx) => {
      await tx.promptVersion.updateMany({
        where: { key: v.key, status: 'canary', id: { not: id } },
        data: { status: 'archived' },
      });
      const updated = await tx.promptVersion.update({
        where: { id },
        data: { status: 'canary', canaryPct: Math.round(pct) },
      });
      this.invalidate(v.key);
      return updated;
    });
  }

  async archive(id: string) {
    if (!this.prisma) throw new Error('prisma not available');
    const v = await this.prisma.promptVersion.findUnique({ where: { id } });
    if (!v) throw new NotFoundException();
    const updated = await this.prisma.promptVersion.update({
      where: { id },
      data: { status: 'archived', canaryPct: 0 },
    });
    this.invalidate(v.key);
    return updated;
  }
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h;
}

/** stable sha256 for content hashing if ever needed */
export function hashPromptBody(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}
