import { Injectable, Logger, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { WebSearchService } from '../web-search/web-search.service';

/**
 * KeywordIntelService — Reverse-ASIN / Tracker / Seed-Expander 三合一关键词情报中枢
 *
 * 设计要点:
 *   - 所有查询硬性按 tenantId 过滤;controller 已通过 JwtAuthGuard 注入 user.tenantId,
 *     service 永远拿外部传入的 tenantId 作为信任边界(不再二次解析 token)。
 *   - LLM 调用统一走 StructuredOutputService(tool_use 强制 JSON Schema),避免手撕 JSON parse。
 *   - 向量聚类委托 EmbeddingModule —— 这是 embedding 模块第一个真实业务消费者。
 *   - reverseAsin 是 long-running,只返回 jobId(后续可接入 workflow-engine / queue);
 *     当前同步先 fake 一个 jobId 落 ScheduledJob,executor / queue 落地后再 link。
 */

const TermIntent = z.enum(['informational', 'commercial', 'branded', 'long_tail', 'navigational']);
type TermIntentT = z.infer<typeof TermIntent>;

const ExpandSchema = z.object({
  terms: z.array(
    z.object({
      term: z.string().min(1).max(120),
      intent: TermIntent,
      cluster_label: z.string().min(1).max(60),
      reasoning: z.string().max(200).optional(),
    }),
  ),
});

const ClusterNarrativeSchema = z.object({
  narrative: z.string().min(20).max(800),
  recommendations: z.array(z.string().min(4).max(200)).max(6),
  theme: z.string().min(2).max(60),
});

// NOTE: we deliberately DO NOT ask the model for search_volume / cpc / competition.
// The LLM has no access to Brand Analytics / Helium10 / Keepa, so any numeric
// "estimate" it emits is a fabrication — and the old code persisted it into the
// searchVolume/cpcCents/competition columns as if it were a measured metric, which
// is the root of the "获取不正确的信息" complaint. We now only solicit the keyword
// string, its intent, a cluster label, and a 0..1 `relevance` judgment (how likely
// these ASINs rank for the term). relevance is a model opinion used only for
// ordering — it is never surfaced or stored as a search-volume number.
const ReverseSchema = z.object({
  terms: z.array(
    z.object({
      term: z.string().min(1).max(120),
      intent: TermIntent,
      cluster_label: z.string().min(1).max(60),
      relevance: z.number().min(0).max(1).optional(),
    }),
  ),
  cluster_summaries: z.array(z.object({ label: z.string(), theme: z.string() })).optional(),
});

/** Provenance tag returned to callers so REST/web/MCP can all show the same honest source label. */
export interface KeywordProvenance {
  source: 'llm_estimate' | 'real' | 'unavailable';
  confidence: number;
  note: string;
}

const LLM_ESTIMATE_PROVENANCE: KeywordProvenance = {
  source: 'llm_estimate',
  confidence: 0.35,
  note:
    '关键词为 LLM 根据 ASIN 列表推断的候选搜索词,可用于选词/投放灵感;搜索量/CPC/竞争度无真实数据源,已留空。' +
    '接入 Brand Analytics SQP 或 Helium10/Keepa 后回填真实指标。',
};

@Injectable()
export class KeywordIntelService {
  private readonly logger = new Logger(KeywordIntelService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
    @Optional() private readonly embeddings?: EmbeddingService,
    @Optional() private readonly webSearch?: WebSearchService,
  ) {}

  // ─────────────────────────────────────────────────────────────
  // 1) Reverse-ASIN
  // ─────────────────────────────────────────────────────────────

  /**
   * reverseAsin —— 用 LLM 模拟"竞品 ASIN → 它们正在拿流量的关键词"反查。
   * 真实生产里这一段应接 Brand Analytics SQP 报表;在没有该报表权限时,先走 LLM 兜底。
   *
   * 返回 jobId —— 调用方轮询 ScheduledJob.status 或订阅 workflow run。
   */
  async reverseAsin(
    tenantId: string,
    asins: string[],
    marketplace: string,
  ): Promise<{
    jobId: string;
    persistedTerms: number;
    clusters: number;
    provenance: KeywordProvenance;
    /** The exact term rows written/updated by THIS call (scoped to these ASINs/marketplace). */
    terms: any[];
    /** clusterId → { id, label, theme } for the clusters this call produced. */
    clusterInfo: Array<{ id: string; label: string; theme: string }>;
  }> {
    this.assertTenant(tenantId);
    const clean = (asins ?? []).map((a) => String(a).trim().toUpperCase()).filter(Boolean);
    if (clean.length === 0) throw new BadRequestException('asins required');
    if (clean.length > 20) throw new BadRequestException('max 20 ASINs per call');

    const jobId = await this.recordJob(tenantId, 'keyword_reverse_asin', { asins: clean, marketplace });

    // Grounding — if a web-search provider is configured, fetch REAL context about
    // these ASINs (product titles, listings, related searches) so the model picks
    // keywords from real market text instead of guessing from the ASIN string.
    const grounding = await this.fetchGrounding(
      `Amazon ${marketplace} ${clean.slice(0, 6).join(' ')} product listing related keywords`,
      marketplace,
    );

    const r = await this.structured.completeZod({
      system:
        '你是 Amazon 关键词情报分析师。给定竞品 ASIN 列表,推断它们最可能正在通过哪些关键词获取自然搜索流量,' +
        '并按用户意图(信息/商业/品牌/长尾)归类。每个关键词必须分配一个 cluster_label(同主题的归一类)。' +
        '⚠ 你没有真实搜索量/CPC/竞争度数据,严禁编造这些数字。只输出关键词文本、意图、聚类标签,' +
        '以及一个 0..1 的 relevance(你判断这些 ASIN 命中该词的可能性,仅用于排序,不是搜索量)。' +
        (grounding ? '\n下方提供了真实联网检索结果,请优先依据这些真实网页文本提取关键词,而不是凭空想象。' : ''),
      user: JSON.stringify({
        asins: clean,
        marketplace,
        ...(grounding ? { real_web_context: grounding.text } : {}),
        instruction:
          '返回 30-60 个最有可能的自然搜索词。只给 term / intent / cluster_label / relevance,' +
          '不要给任何搜索量、CPC 或竞争度数字。',
      }),
      schema: ReverseSchema,
      model: 'sonnet',
      maxRetries: 1,
      tenantId,
      reasonTag: 'keyword_reverse_asin',
    });
    if (!r.ok) {
      this.logger.warn(`reverseAsin LLM failed: ${r.error}`);
      await this.markJob(jobId, 'failed', r.error);
      return {
        jobId,
        persistedTerms: 0,
        clusters: 0,
        provenance: { source: 'unavailable', confidence: 0, note: `LLM 调用失败: ${r.error}` },
        terms: [],
        clusterInfo: [],
      };
    }

    // Dedup by normalized term — the model frequently emits near-identical phrasings
    // ("yoga mat" / "Yoga Mat " / "yoga  mat"), which used to create duplicate rows.
    const seenTerms = new Set<string>();
    const terms = r.data.terms
      .map((t) => ({ ...t, term: t.term.replace(/\s+/g, ' ').trim() }))
      .filter((t) => {
        const key = t.term.toLowerCase();
        if (!key || seenTerms.has(key)) return false;
        seenTerms.add(key);
        return true;
      })
      // most-relevant first so the persisted/returned order is meaningful
      .sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));

    const clusterMap = new Map<string, string>(); // label → clusterId
    const summaries = new Map<string, string>(); // label → theme
    for (const s of r.data.cluster_summaries ?? []) summaries.set(s.label, s.theme);

    for (const t of terms) {
      const label = t.cluster_label.trim();
      if (clusterMap.has(label)) continue;
      const theme = summaries.get(label) ?? label;
      const cluster = await (this.prisma as any).keywordCluster.create({
        data: { tenantId, label, theme, termCount: 0 },
      });
      clusterMap.set(label, cluster.id);
    }

    let inserted = 0;
    // Collect the exact rows this call wrote so the caller can return job-scoped
    // results instead of re-querying tenant-wide recent terms (which leaks other
    // markets'/prior runs' keywords into this competitor reverse lookup).
    const persistedRows: any[] = [];
    for (const t of terms) {
      const clusterId = clusterMap.get(t.cluster_label.trim()) ?? null;
      try {
        const row = await (this.prisma as any).keywordTerm.upsert({
          where: { tenantId_term_marketplace: { tenantId, term: t.term, marketplace } },
          // New terms get NULL metric columns — we have no real source, so we must not
          // write a measured-looking number. On update we leave existing metric values
          // untouched (they may be real data seeded from SP-API / a future provider).
          create: {
            tenantId,
            term: t.term,
            marketplace,
            intent: t.intent,
            searchVolume: null,
            competition: null,
            cpcCents: null,
            clusterId,
          },
          update: {
            intent: t.intent,
            clusterId,
          },
        });
        persistedRows.push(row);
        inserted++;
      } catch (e: any) {
        // 没有 compound unique 时 fallback create
        try {
          const row = await (this.prisma as any).keywordTerm.create({
            data: {
              tenantId,
              term: t.term,
              marketplace,
              intent: t.intent,
              searchVolume: null,
              competition: null,
              cpcCents: null,
              clusterId,
            },
          });
          persistedRows.push(row);
          inserted++;
        } catch (e2: any) {
          this.logger.warn(`term insert skipped term=${t.term}: ${e2.message}`);
        }
      }
    }

    // 回填 clusters termCount
    for (const [label, clusterId] of clusterMap.entries()) {
      const count = terms.filter((t) => t.cluster_label.trim() === label).length;
      await (this.prisma as any).keywordCluster.update({ where: { id: clusterId }, data: { termCount: count } });
    }

    await this.markJob(jobId, 'done', `terms=${inserted} clusters=${clusterMap.size}`);

    const provenance: KeywordProvenance = grounding
      ? {
          source: 'llm_estimate',
          confidence: 0.55,
          note:
            LLM_ESTIMATE_PROVENANCE.note +
            ` 关键词已结合联网检索(${grounding.provider})的真实网页文本提取,相关性更高。`,
        }
      : LLM_ESTIMATE_PROVENANCE;
    const clusterInfo = Array.from(clusterMap.entries()).map(([label, id]) => ({
      id,
      label,
      theme: summaries.get(label) ?? label,
    }));
    return {
      jobId,
      persistedTerms: inserted,
      clusters: clusterMap.size,
      provenance,
      terms: persistedRows,
      clusterInfo,
    };
  }

  /**
   * Pull a compact block of real web results for prompt grounding. Returns null
   * when no web-search provider is configured (caller then falls back to its
   * honest, non-fabricating behavior — it must NOT invent data instead).
   */
  private async fetchGrounding(
    query: string,
    marketplace: string,
  ): Promise<{ text: string; provider: string } | null> {
    if (!this.webSearch?.isConfigured()) return null;
    try {
      const market = marketplace === 'US' ? 'en-US' : undefined;
      const block = await this.webSearch.groundingBlock(query, { count: 6, market });
      if (!block) return null;
      return { text: block.text.slice(0, 4000), provider: block.provenance.provider };
    } catch (e: any) {
      this.logger.warn(`keyword grounding failed: ${e?.message ?? e}`);
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 2) Seed Expander
  // ─────────────────────────────────────────────────────────────

  async expandSeed(tenantId: string, seeds: string[], marketplace: string): Promise<any[]> {
    this.assertTenant(tenantId);
    const clean = (seeds ?? []).map((s) => String(s).trim()).filter(Boolean);
    if (clean.length === 0) throw new BadRequestException('seedKeywords required');

    const grounding = await this.fetchGrounding(
      `${clean.slice(0, 5).join(' ')} ${marketplace} related searches long tail keywords`,
      marketplace,
    );

    const r = await this.structured.completeZod({
      system:
        '你是亚马逊 SEO 关键词扩词专家。给定种子词,扩出 20-40 个相关长尾词,分意图分主题。' +
        '每条都必须带 cluster_label(同主题的归一标签)。' +
        (grounding ? '\n下方提供真实联网检索结果,请优先从中提炼真实存在的搜索意图与长尾变体。' : ''),
      user: JSON.stringify({
        seeds: clean,
        marketplace,
        ...(grounding ? { real_web_context: grounding.text } : {}),
        hint: '覆盖商业意图 / 信息意图 / 长尾变体',
      }),
      schema: ExpandSchema,
      model: 'sonnet',
      maxRetries: 1,
      tenantId,
      reasonTag: 'keyword_expand_seed',
    });

    if (!r.ok) {
      this.logger.warn(`expandSeed failed: ${r.error}`);
      return [];
    }

    // Dedup near-identical expansions before persisting.
    const seenExpand = new Set<string>();
    const expandTerms = r.data.terms
      .map((t) => ({ ...t, term: t.term.replace(/\s+/g, ' ').trim() }))
      .filter((t) => {
        const key = t.term.toLowerCase();
        if (!key || seenExpand.has(key)) return false;
        seenExpand.add(key);
        return true;
      });

    const clusterMap = new Map<string, string>();
    for (const t of expandTerms) {
      const label = t.cluster_label.trim();
      if (clusterMap.has(label)) continue;
      const cluster = await (this.prisma as any).keywordCluster.create({
        data: { tenantId, label, theme: label, termCount: 0 },
      });
      clusterMap.set(label, cluster.id);
    }

    const persisted: any[] = [];
    for (const t of expandTerms) {
      const clusterId = clusterMap.get(t.cluster_label.trim()) ?? null;
      try {
        const row = await (this.prisma as any).keywordTerm.create({
          data: { tenantId, term: t.term, marketplace, intent: t.intent, clusterId },
        });
        persisted.push(row);
      } catch (e: any) {
        // 如果是 unique 冲突 —— 找出来照旧返回
        const existing = await (this.prisma as any).keywordTerm.findFirst({
          where: { tenantId, term: t.term, marketplace },
        });
        if (existing) persisted.push(existing);
      }
    }
    for (const [label, clusterId] of clusterMap.entries()) {
      const count = persisted.filter((p) => p.clusterId === clusterId).length;
      await (this.prisma as any).keywordCluster.update({ where: { id: clusterId }, data: { termCount: count } });
    }
    return persisted;
  }

  // ─────────────────────────────────────────────────────────────
  // 3) Rank Tracker
  // ─────────────────────────────────────────────────────────────

  async trackKeywords(
    tenantId: string,
    asin: string,
    keywords: string[],
    marketplace: string,
    frequency = 'daily',
  ): Promise<any> {
    this.assertTenant(tenantId);
    const cleanAsin = String(asin ?? '').trim().toUpperCase();
    if (!cleanAsin) throw new BadRequestException('asin required');
    const cleanKws = (keywords ?? []).map((k) => String(k).trim()).filter(Boolean);
    if (cleanKws.length === 0) throw new BadRequestException('keywords required');

    // 把每个 keyword 都 upsert 成 KeywordTerm 拿到 id
    const termIds: string[] = [];
    for (const k of cleanKws) {
      const existing = await (this.prisma as any).keywordTerm.findFirst({
        where: { tenantId, term: k, marketplace },
      });
      const term =
        existing ??
        (await (this.prisma as any).keywordTerm.create({
          data: { tenantId, term: k, marketplace, intent: 'commercial' },
        }));
      termIds.push(term.id);
    }

    const tracker = await (this.prisma as any).keywordTracker.create({
      data: { tenantId, asin: cleanAsin, marketplace, keywordTermIds: termIds, frequency },
    });

    // Initial snapshot — honest default: no real SERP scraper is wired, so this is a
    // no-op unless demo simulation is explicitly enabled (see snapshotRanks). The
    // tracker is still created; ranks populate once a real rank source runs.
    await this.snapshotRanks(tracker.id);

    return tracker;
  }

  async getTrackerByAsin(tenantId: string, asin: string): Promise<any> {
    this.assertTenant(tenantId);
    const cleanAsin = String(asin ?? '').trim().toUpperCase();
    const tracker = await (this.prisma as any).keywordTracker.findFirst({
      where: { tenantId, asin: cleanAsin },
      orderBy: { createdAt: 'desc' },
    });
    if (!tracker) throw new NotFoundException(`no tracker for asin=${cleanAsin}`);
    const snapshots = await (this.prisma as any).keywordRankSnapshot.findMany({
      where: { tenantId, trackerId: tracker.id },
      orderBy: { takenAt: 'asc' },
      take: 500,
    });
    // term 元数据
    const termIds: string[] = tracker.keywordTermIds ?? [];
    const terms = termIds.length
      ? await (this.prisma as any).keywordTerm.findMany({ where: { tenantId, id: { in: termIds } } })
      : [];
    return { tracker, snapshots, terms };
  }

  /**
   * snapshotRanks — cron / manual snapshot entry point.
   *
   * There is NO real SERP rank scraper wired. The old implementation fabricated a
   * random rank (1..80) per keyword and persisted it as a real organic rank, so the
   * rank-tracker chart showed pure noise that looked like measured data — a direct
   * source of "不正确的信息". Honest default now: take NO snapshot unless demo
   * simulation is explicitly requested (opts.simulate, or SEED_DEMO_DATA=true).
   * When a real rank source is added later, gate it the same way (real first, then
   * simulate fallback only for demos).
   */
  async snapshotRanks(trackerId: string, opts: { simulate?: boolean } = {}): Promise<any[]> {
    const tracker = await (this.prisma as any).keywordTracker.findUnique({ where: { id: trackerId } });
    if (!tracker) throw new NotFoundException(`tracker ${trackerId} not found`);

    const simulate = opts.simulate === true || process.env.SEED_DEMO_DATA === 'true';
    if (!simulate) {
      this.logger.warn(
        `snapshotRanks tracker=${trackerId}: no real SERP rank source configured — skipping snapshot. ` +
          `Pass { simulate: true } or set SEED_DEMO_DATA=true to generate demo ranks.`,
      );
      return [];
    }

    const termIds: string[] = tracker.keywordTermIds ?? [];
    const taken: any[] = [];
    for (const termId of termIds) {
      const rank = 1 + Math.floor(Math.random() * 80);
      const snap = await (this.prisma as any).keywordRankSnapshot.create({
        data: {
          tenantId: tracker.tenantId,
          trackerId: tracker.id,
          keywordTermId: termId,
          rank,
          page: Math.ceil(rank / 16),
          isOrganic: true,
          isSponsored: false,
        },
      });
      taken.push(snap);
    }
    return taken;
  }

  // ─────────────────────────────────────────────────────────────
  // 4) Terms list / Cluster narrate
  // ─────────────────────────────────────────────────────────────

  async listTerms(
    tenantId: string,
    opts: { q?: string; clusterId?: string; minVolume?: number; limit?: number; cursor?: string },
  ): Promise<{ items: any[]; nextCursor: string | null }> {
    this.assertTenant(tenantId);
    const take = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const where: any = { tenantId };
    if (opts.q) where.term = { contains: opts.q, mode: 'insensitive' };
    if (opts.clusterId) where.clusterId = opts.clusterId;
    if (typeof opts.minVolume === 'number') where.searchVolume = { gte: opts.minVolume };
    const items = await (this.prisma as any).keywordTerm.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    });
    const hasMore = items.length > take;
    const trimmed = hasMore ? items.slice(0, take) : items;
    return { items: trimmed, nextCursor: hasMore ? trimmed[trimmed.length - 1].id : null };
  }

  async narrateCluster(tenantId: string, clusterId: string): Promise<any> {
    this.assertTenant(tenantId);
    const cluster = await (this.prisma as any).keywordCluster.findFirst({
      where: { id: clusterId, tenantId },
    });
    if (!cluster) throw new NotFoundException(`cluster ${clusterId} not found`);
    const terms = await (this.prisma as any).keywordTerm.findMany({
      where: { tenantId, clusterId },
      take: 80,
    });

    const r = await this.structured.completeZod({
      system:
        '你是 Amazon listing 与广告策略顾问。给定一个关键词聚类(包含若干词),' +
        '用 4-6 句话写一个简短叙事,说明这组词代表的用户意图,给出 3-5 条可执行建议(listing 文案 / SP 广告 / Bid 策略)。',
      user: JSON.stringify({
        cluster_label: cluster.label,
        existing_theme: cluster.theme,
        terms: terms.map((t: any) => ({
          term: t.term,
          intent: t.intent,
          searchVolume: t.searchVolume,
          competition: t.competition,
        })),
      }),
      schema: ClusterNarrativeSchema,
      model: 'sonnet',
      maxRetries: 1,
      tenantId,
      reasonTag: 'keyword_cluster_narrate',
    });

    if (!r.ok) {
      throw new BadRequestException(`narrate failed: ${r.error}`);
    }

    const updated = await (this.prisma as any).keywordCluster.update({
      where: { id: clusterId },
      data: { narrative: r.data.narrative, theme: r.data.theme },
    });
    return { cluster: updated, recommendations: r.data.recommendations };
  }

  /**
   * clusterTerms — 调用方传入一组 termIds,用 embedding 重新聚类。
   * 简化实现:贪心聚类(相似度阈值);生产可换 HDBSCAN。
   */
  async clusterTerms(tenantId: string, termIds: string[]): Promise<any[]> {
    this.assertTenant(tenantId);
    if (!this.embeddings) {
      throw new BadRequestException('embedding service unavailable');
    }
    const terms = await (this.prisma as any).keywordTerm.findMany({
      where: { tenantId, id: { in: termIds } },
    });
    if (terms.length === 0) return [];

    const vectors = await this.embeddings.embedBatch(terms.map((t: any) => t.term));
    const buckets: { centroid: number[]; ids: string[]; labels: string[] }[] = [];
    const THRESH = 0.78;

    for (let i = 0; i < terms.length; i++) {
      const v = vectors[i];
      let best = -1;
      let bestSim = -1;
      for (let b = 0; b < buckets.length; b++) {
        const sim = this.embeddings.cosineSimilarity(v, buckets[b].centroid);
        if (sim > bestSim) {
          bestSim = sim;
          best = b;
        }
      }
      if (best >= 0 && bestSim >= THRESH) {
        buckets[best].ids.push(terms[i].id);
        buckets[best].labels.push(terms[i].term);
      } else {
        buckets.push({ centroid: v.slice(), ids: [terms[i].id], labels: [terms[i].term] });
      }
    }

    const clusters: any[] = [];
    for (const b of buckets) {
      const label = b.labels[0].slice(0, 60);
      const cluster = await (this.prisma as any).keywordCluster.create({
        data: { tenantId, label, theme: label, termCount: b.ids.length },
      });
      await (this.prisma as any).keywordTerm.updateMany({
        where: { tenantId, id: { in: b.ids } },
        data: { clusterId: cluster.id },
      });
      clusters.push(cluster);
    }
    return clusters;
  }

  // ─────────────────────────────────────────────────────────────
  // helpers
  // ─────────────────────────────────────────────────────────────

  private assertTenant(tenantId: string): void {
    if (!tenantId || typeof tenantId !== 'string') {
      throw new BadRequestException('tenantId missing — auth misconfigured');
    }
  }

  private async recordJob(tenantId: string, type: string, payload: any): Promise<string> {
    // 兼容:若 ScheduledJob 模型存在则落 row,否则返回伪 id —— 不阻塞主流程。
    try {
      const job = await (this.prisma as any).scheduledJob.create({
        data: {
          tenantId,
          type,
          status: 'queued',
          payload: payload as any,
          runAt: new Date(),
        },
      });
      return job.id;
    } catch (e) {
      return `local:${Date.now().toString(36)}`;
    }
  }

  private async markJob(jobId: string, status: string, note?: string): Promise<void> {
    if (jobId.startsWith('local:')) return;
    try {
      await (this.prisma as any).scheduledJob.update({
        where: { id: jobId },
        data: { status, lastError: note ?? null, lastRunAt: new Date() },
      });
    } catch {
      // 无该字段就算了
    }
  }
}
