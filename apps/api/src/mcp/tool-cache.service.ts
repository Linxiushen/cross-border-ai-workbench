import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../common/prisma.service';
import { MCPTool, MCPToolResult, ProvenanceTag } from './mcp.types';

interface CachedToolEnvelope {
  _linkfoxToolCache: 1;
  output: MCPToolResult['output'];
  provenance: ProvenanceTag;
  storedAt: string;
}

function readEnvelope(value: unknown): CachedToolEnvelope | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const envelope = value as CachedToolEnvelope;
  if (envelope._linkfoxToolCache !== 1 || !envelope.output || typeof envelope.output !== 'object' ||
    !envelope.provenance || !['real', 'cached_real'].includes(envelope.provenance.source) ||
    typeof envelope.storedAt !== 'string' || !Number.isFinite(Date.parse(envelope.storedAt))) return undefined;
  return envelope;
}

/**
 * ToolCacheService — wrap deterministic tools 的执行结果。
 *
 * 设计原则:
 *   - 仅当工具 definition.cache 存在才生效（opt-in，避免误缓存有副作用的工具）
 *   - key = sha256(tenantId + toolName + canonicalJSON(input)) —— 同租户隔离，跨用户共享
 *   - 命中：自动更新 hit_count + last_hit_at，返回原结果但 creditsCharged = 0（用户不为缓存付钱）
 *   - 未命中：执行真实工具，把结果 upsert（避免并发竞争产生重复行）
 *   - 错误不缓存（避免噩梦：第一次失败的结果永久占位）
 *
 * 工程权衡:
 *   - canonical JSON: 对 input 做 key 排序后 stringify，避免 {a:1,b:2} 和 {b:2,a:1} 算两次
 *   - hash 用 sha256 16字节就够（用 32 字节避免后续撞库担心）
 *   - 过期清理走 cron（默认 1h 跑一次）
 */
@Injectable()
export class ToolCacheService {
  private readonly logger = new Logger(ToolCacheService.name);
  // ops 看 hit rate 用的内存计数器（轻量埋点，准确的看 tool_cache 表）
  private stats = { lookups: 0, hits: 0, misses: 0 };

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /**
   * 包装一次工具调用：先查缓存，命中则返回；未命中则执行 fn 并写缓存。
   * 不可缓存的工具（definition.cache 不存在）会跳过整层直接执行 fn。
   */
  async runWithCache(
    tool: MCPTool,
    tenantId: string,
    input: any,
    fn: () => Promise<MCPToolResult>,
  ): Promise<MCPToolResult & { _cacheHit?: boolean }> {
    const cacheCfg = tool.definition.cache;
    if (!cacheCfg || !this.prisma || tool.definition.requiresApproval ||
      !Number.isFinite(cacheCfg.ttlSeconds) || cacheCfg.ttlSeconds <= 0) {
      return fn();
    }

    this.stats.lookups++;
    const inputHash = this.hashInput(input);
    const now = new Date();

    // 1) Lookup
    const cached = await this.prisma.toolCache.findUnique({
      where: {
        tenantId_toolName_inputHash: {
          tenantId,
          toolName: tool.definition.name,
          inputHash,
        },
      } as any,
    }).catch(() => null);

    const envelope = readEnvelope(cached?.output);
    if (cached && cached.expiresAt > now && envelope) {
      this.stats.hits++;
      // fire-and-forget 更新 hit_count
      this.prisma.toolCache
        .update({
          where: { id: cached.id },
          data: { hitCount: { increment: 1 }, lastHitAt: now },
        })
        .catch(() => {});
      this.logger.debug(`cache hit tool=${tool.definition.name} input=${inputHash.slice(0, 8)}…`);
      // Preserve the original declaration. Cache row creation (or refresh)
      // cannot establish when an upstream dataset was actually acquired.
      return {
        output: envelope.output,
        artifacts: (cached.artifacts as any) ?? undefined,
        creditsCharged: 0, // 命中不收费 —— 给租户的省钱信号
        provenance: {
          ...envelope.provenance,
          source: 'cached_real',
          note: [envelope.provenance.note, `工具结果缓存于 ${envelope.storedAt}`].filter(Boolean).join('; '),
        },
        _cacheHit: true,
      };
    }

    this.stats.misses++;

    // 2) Execute fresh
    const result = await fn();

    // 3) Save (don't await — 不阻塞返回；upsert 避免并发同输入双写)
    // 只缓存**真实**结果:synthetic / estimated / 不可用 的结果**不入缓存**,否则会把
    // "暂时不可用 / 估算值"当真值反复回放,违背数据诚实。命中时统一标 cached_real(见上方读取处)。
    const prov = result.provenance;
    const cacheable = prov && (prov.source === 'real' || prov.source === 'cached_real') &&
      result.output && !result.output.error && result.output.ok !== false && result.output.success !== false;
    if (cacheable) {
      const storedAt = new Date();
      const expiresAt = new Date(storedAt.getTime() + cacheCfg.ttlSeconds * 1000);
      // Keep metadata outside the tool's own output, without a DB migration.
      // Versioned keys never read legacy rows whose provenance was discarded.
      const output: CachedToolEnvelope = { _linkfoxToolCache: 1, output: result.output, provenance: { ...prov }, storedAt: storedAt.toISOString() };
      this.prisma.toolCache
        .upsert({
          where: {
            tenantId_toolName_inputHash: {
              tenantId,
              toolName: tool.definition.name,
              inputHash,
            },
          } as any,
          create: {
            tenantId,
            toolName: tool.definition.name,
            inputHash,
            output: output as any,
            artifacts: (result.artifacts as any) ?? null,
            creditsSaved: result.creditsCharged ?? 0,
            expiresAt,
          },
          update: {
            output: output as any,
            artifacts: (result.artifacts as any) ?? null,
            creditsSaved: result.creditsCharged ?? 0,
            expiresAt,
            hitCount: 0,
          },
        })
        .catch((e) => this.logger.warn(`tool_cache upsert failed: ${e.message}`));
    }

    return { ...result, _cacheHit: false };
  }

  /** 报表：最近 N 天的 hit rate / 总省钱（积分） */
  async report(days = 7) {
    if (!this.prisma) return { days, totals: null, byTool: [] };
    const since = new Date(Date.now() - days * 86400_000);
    const rows = await this.prisma.toolCache.findMany({
      where: { createdAt: { gte: since } },
      select: { toolName: true, hitCount: true, creditsSaved: true },
    });
    const byTool = new Map<string, { entries: number; hits: number; savedCredits: number }>();
    for (const r of rows) {
      const e = byTool.get(r.toolName) ?? { entries: 0, hits: 0, savedCredits: 0 };
      e.entries++;
      e.hits += r.hitCount;
      e.savedCredits += r.hitCount * r.creditsSaved;
      byTool.set(r.toolName, e);
    }
    const tools = Array.from(byTool.entries()).map(([toolName, v]) => ({
      toolName,
      entries: v.entries,
      hits: v.hits,
      hitRate: v.entries > 0 ? +(v.hits / (v.hits + v.entries)).toFixed(3) : 0,
      savedCredits: v.savedCredits,
    }));
    const totals = {
      entries: rows.length,
      hits: rows.reduce((s, r) => s + r.hitCount, 0),
      savedCredits: rows.reduce((s, r) => s + r.hitCount * r.creditsSaved, 0),
      memorySinceBoot: { ...this.stats },
    };
    return { days, totals, byTool: tools };
  }

  /** Cron 入口：清理过期项 */
  async purgeExpired(): Promise<{ deleted: number }> {
    if (!this.prisma) return { deleted: 0 };
    const r = await this.prisma.toolCache.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (r.count > 0) this.logger.log(`tool_cache purge: ${r.count} expired entries`);
    return { deleted: r.count };
  }

  /** 手动 invalidate：admin 改了底层数据想强制刷新 */
  async invalidate(opts: { tenantId?: string; toolName?: string }): Promise<{ deleted: number }> {
    if (!this.prisma) return { deleted: 0 };
    const r = await this.prisma.toolCache.deleteMany({
      where: {
        ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
        ...(opts.toolName ? { toolName: opts.toolName } : {}),
      },
    });
    return { deleted: r.count };
  }

  // ── hash helpers

  private hashInput(input: any): string {
    const canonical = canonicalJSON(input);
    return createHash('sha256').update('provenance-v1:' + canonical).digest('hex');
  }
}

/** Stable key-sorted JSON —— 保证 {a:1,b:2} 和 {b:2,a:1} hash 相同 */
function canonicalJSON(v: any): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
}
