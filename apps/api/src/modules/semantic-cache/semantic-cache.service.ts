import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EmbeddingService } from '../embedding/embedding.service';
import { ModelRouterService } from '../router/model-router.service';
import { PrismaService } from '../../common/prisma.service';
import { LruTtlStore } from './lru-ttl.store';
import { exactKey, buildNamespace, NormalizeOptions } from './cache-key.util';

/**
 * SemanticCacheService —— 语义级 LLM 响应缓存
 *
 * 为什么不用普通 KV 缓存：用户很少问一模一样的字，但常问"语义等价"的问题
 * （"怎么写无线耳机 listing" vs "帮我生成 wireless earbuds 的 listing"）。
 * 精确缓存命中率极低；语义缓存用 embedding 相似度召回近义 query，命中率高得多。
 *
 * 两级命中:
 *   1. exact: 归一化 + sha256 完全相同（0 embedding 成本）
 *   2. semantic: 归一化不同，但 cosine(query, cached) ≥ threshold
 *
 * 命中即省一次 LLM 调用——用 ModelRouterService.estimate 估算省下的 token/USD，累计成 ROI 指标。
 *
 * 内存层 LruTtlStore 抗热路径；DB 层 SemanticCacheEntry 做持久化（重启 warm load + 跨实例可见）。
 */

export interface CacheLookupResult {
  hit: 'exact' | 'semantic' | 'miss';
  value?: string;
  similarity?: number;
  cachedQuery?: string;
}

export interface CacheGetOptions {
  tenantId?: string;
  purpose: string;
  model?: string;
  temperature?: number;
  /** 语义命中阈值，0..1，默认 0.92（高，避免错误复用） */
  threshold?: number;
  ttlMs?: number;
  normalize?: NormalizeOptions;
  /** 仅精确匹配：跳过语义召回(不 embed)。用于幂等键(如 图片URL+prompt)——语义模糊匹配无意义且有误用风险。 */
  exactOnly?: boolean;
}

interface CachedEntry {
  queryNorm: string;
  embedding: number[];
  response: string;
}

const DEFAULT_THRESHOLD = 0.92;
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000; // 6h
const MAX_ENTRIES_PER_NS = 2000;

@Injectable()
export class SemanticCacheService {
  private readonly logger = new Logger(SemanticCacheService.name);
  private readonly stores = new Map<string, LruTtlStore<CachedEntry>>();
  private stats = {
    exactHits: 0,
    semanticHits: 0,
    misses: 0,
    stores: 0,
    tokensSaved: 0,
    usdSaved: 0,
  };

  constructor(
    private readonly embeddings: EmbeddingService,
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  /**
   * 查缓存。先精确后语义。语义查需要 embed query（仅当精确 miss 时才付这个成本）。
   */
  async get(query: string, opts: CacheGetOptions): Promise<CacheLookupResult> {
    const ns = buildNamespace(opts);
    const store = this.storeFor(ns);
    const key = exactKey(ns, query, opts.normalize);

    // 1) 精确
    const exact = store.get(key);
    if (exact) {
      this.stats.exactHits++;
      this.recordSavings(opts, exact.response);
      return { hit: 'exact', value: exact.response, similarity: 1, cachedQuery: exact.queryNorm };
    }

    // 2) 语义（exactOnly 时跳过：幂等键不做模糊召回，也省一次 embed）
    const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
    const candidates = store.entries();
    if (!opts.exactOnly && candidates.length > 0) {
      const qVec = await this.embeddings.embed(query);
      let best: { sim: number; entry: CachedEntry } | null = null;
      for (const { entry } of candidates) {
        const cached = entry.value;
        const sim = this.embeddings.cosineSimilarity(qVec, cached.embedding);
        if (sim >= threshold && (!best || sim > best.sim)) {
          best = { sim, entry: cached };
        }
      }
      if (best) {
        this.stats.semanticHits++;
        this.recordSavings(opts, best.entry.response);
        return { hit: 'semantic', value: best.entry.response, similarity: +best.sim.toFixed(4), cachedQuery: best.entry.queryNorm };
      }
    }

    this.stats.misses++;
    return { hit: 'miss' };
  }

  /** 写缓存（embed query 存起来供后续语义召回） */
  async set(query: string, response: string, opts: CacheGetOptions): Promise<void> {
    const ns = buildNamespace(opts);
    const store = this.storeFor(ns);
    const key = exactKey(ns, query, opts.normalize);
    // exactOnly：只为精确命中存，不付 embed 成本（幂等键无需语义召回）。
    const embedding = opts.exactOnly ? [] : await this.embeddings.embed(query);
    const norm = query.trim();

    store.set(key, { queryNorm: norm, embedding, response }, opts.ttlMs ?? DEFAULT_TTL_MS);
    this.stats.stores++;

    // 异步落库（失败不影响主流程）
    if (this.prisma) {
      const expiresAt = new Date(Date.now() + (opts.ttlMs ?? DEFAULT_TTL_MS));
      this.prisma.semanticCacheEntry
        .upsert({
          where: { namespace_queryHash: { namespace: ns, queryHash: key } },
          create: {
            tenantId: opts.tenantId ?? null,
            namespace: ns,
            queryHash: key,
            queryNorm: norm.slice(0, 1000),
            response,
            embedding: embedding as any,
            model: opts.model ?? null,
            expiresAt,
          },
          update: { response, embedding: embedding as any, expiresAt, hits: { increment: 0 } },
        })
        .catch((e) => this.logger.warn(`cache persist failed: ${e.message}`));
    }
  }

  /**
   * 便捷封装：查不到才跑 producer，并把结果写回缓存。
   * 返回 { value, cached } —— cached 表明是否命中。
   */
  async cached(
    query: string,
    opts: CacheGetOptions,
    producer: () => Promise<string>,
  ): Promise<{ value: string; cached: boolean; via: CacheLookupResult['hit'] }> {
    const lookup = await this.get(query, opts);
    if (lookup.hit !== 'miss' && lookup.value !== undefined) {
      return { value: lookup.value, cached: true, via: lookup.hit };
    }
    const value = await producer();
    await this.set(query, value, opts);
    return { value, cached: false, via: 'miss' };
  }

  /** 失效某 namespace（prompt 改版 / 模型升级后清旧缓存） */
  invalidateNamespace(parts: { tenantId?: string; purpose: string; model?: string; temperature?: number }) {
    const ns = buildNamespace(parts);
    this.stores.get(ns)?.clear();
    if (this.prisma) {
      this.prisma.semanticCacheEntry.deleteMany({ where: { namespace: ns } }).catch(() => undefined);
    }
  }

  getStats() {
    const totalLookups = this.stats.exactHits + this.stats.semanticHits + this.stats.misses;
    const hits = this.stats.exactHits + this.stats.semanticHits;
    return {
      ...this.stats,
      usdSaved: +this.stats.usdSaved.toFixed(4),
      hitRate: totalLookups === 0 ? 0 : +(hits / totalLookups).toFixed(4),
      namespaces: this.stores.size,
      memEntries: [...this.stores.values()].reduce((s, st) => s + st.stats().size, 0),
    };
  }

  /** 每 30 分钟清理过期内存项 */
  @Cron(CronExpression.EVERY_30_MINUTES)
  pruneExpired() {
    let removed = 0;
    for (const store of this.stores.values()) removed += store.prune();
    if (removed > 0) this.logger.log(`pruned ${removed} expired cache entries`);
  }

  private storeFor(ns: string): LruTtlStore<CachedEntry> {
    let s = this.stores.get(ns);
    if (!s) {
      s = new LruTtlStore<CachedEntry>(MAX_ENTRIES_PER_NS, DEFAULT_TTL_MS);
      this.stores.set(ns, s);
    }
    return s;
  }

  private recordSavings(opts: CacheGetOptions, response: string) {
    if (!this.router) return;
    const tier = (opts.model as any) ?? 'sonnet';
    try {
      const est = this.router.estimate(response, tier === 'haiku' || tier === 'opus' ? tier : 'sonnet');
      this.stats.tokensSaved += est.tokens;
      this.stats.usdSaved += est.usd;
    } catch {
      /* 估算失败忽略 */
    }
  }
}
