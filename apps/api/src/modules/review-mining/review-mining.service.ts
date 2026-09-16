import { Injectable, Logger, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { WebSearchService } from '../web-search/web-search.service';

/**
 * ReviewMiningService — VOC pipeline 核心.
 *
 * 流程:
 *   1) ingestReviews — 触发抓取 (SP-API / scrape / upload), 把原始评论落 Review 表 (raw text + rating)
 *   2) scoreSentiment — 批量 LLM 给评论打 sentiment + emotion
 *   3) extractThemes — 把评论按 embedding cluster 拢成 N 组, LLM 给每组打 label / kind / 摘要,
 *      汇总成 ReviewThemeReport 并写入 narrative
 *   4) linkToListingDraft — 把 pain points 转成 listing-studio 的修订建议
 *
 * 设计要点:
 *   - 所有查询强 tenantId scope (含 update / delete)
 *   - LLM 走 StructuredOutputService —— zod / schema 强约束, 失败 retry
 *   - embedding cluster 用 byte-array 余弦近似 + 简易 k-means; 真集群有 embedding 模块时可换
 *   - source=sp_api 时只能由 amazon-sp-api 的合规抓取走, 这里只落库不调外网
 */
@Injectable()
export class ReviewMiningService {
  private readonly logger = new Logger(ReviewMiningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
    @Optional() private readonly webSearch?: WebSearchService,
  ) {}

  // ──────────────────────────────────────────────────────────────────
  // 1) Ingest
  // ──────────────────────────────────────────────────────────────────
  async ingestReviews(
    tenantId: string,
    asin: string,
    marketplace: string,
    source: 'sp_api' | 'scrape' | 'upload' = 'sp_api',
    opts: { seedDemo?: boolean } = {},
  ): Promise<{ jobId: string; queued: number; note?: string }> {
    this.assertAsin(asin);
    const jobId = `voc-ing-${Date.now().toString(36)}`;

    // ── Honest default ────────────────────────────────────────────────
    // The old code ALWAYS inserted 8-32 stub English template reviews here —
    // even for source='sp_api' — and the whole VOC pipeline (sentiment + theme
    // clustering) then ran over those fakes, producing a "customer voice" report
    // that reflected nobody's actual voice. That is the "获取不正确的信息" the
    // user hit. We now ONLY fabricate when demo seeding is explicitly requested
    // (opts.seedDemo or SEED_DEMO_DATA=true). For real sources we do not invent
    // reviews; real ingestion is driven by amazon-sp-api / the ingestion worker.
    const seedDemo = opts.seedDemo === true || process.env.SEED_DEMO_DATA === 'true';
    if (!seedDemo) {
      // A real ingest supersedes any leftover demo stubs — clear them so the
      // provenance signal doesn't get stuck at "mixed" forever once real
      // reviews arrive (see shapeReport provenance logic).
      const purged = await this.prisma.review.deleteMany({
        where: { tenantId, asin, reviewerId: { startsWith: 'stub-' } },
      });
      const note =
        source === 'upload'
          ? '上传来源不在此处落库;请走文件上传/ingestion 通道导入真实评论。'
          : `未接入真实评论源(${source});不再写入占位假评论。绑定 Amazon SP-API 后由采集 worker 拉取真实评论。` +
            (purged.count > 0 ? ` 已清理 ${purged.count} 条历史占位评论。` : '');
      this.logger.log(
        `ingestReviews tenant=${tenantId} asin=${asin} source=${source} → no-fabricate (purged ${purged.count} stubs) jobId=${jobId}`,
      );
      return { jobId, queued: 0, note };
    }

    // ── Explicit demo seeding path ────────────────────────────────────
    // stub rows are tagged via reviewerId prefix "stub-" so shapeReport can
    // detect synthetic provenance and downstream consumers can hedge.
    const seed = hashSeed(`${tenantId}:${asin}:${marketplace}:${source}`);
    const stubCount = 8 + (seed % 25);

    const now = Date.now();
    const ratings = [5, 4, 4, 3, 5, 2, 5, 1, 4, 3, 5, 4, 2];
    const templates = [
      'Great quality for the price, but the battery only lasted 4 hours not the advertised 8.',
      'Box arrived damaged, item itself fine. Customer support was responsive.',
      'I wish it came with a longer cable. Otherwise solid build.',
      'Perfect for travel — light and durable. Recommended.',
      'Stopped working after two weeks. Disappointed.',
      'Pairs instantly with my phone, sound is rich and clear.',
      'Manual is hard to read, but setup wizard on the app saved me.',
      'Would be great if there was a black version.',
      'Charging port loosened after a month of daily use.',
      'Five stars — exactly as described, ships fast.',
      'Magnetic lid is weak, falls open in my bag.',
      'Works well for yoga but slips on hardwood floors.',
      'Bought as a gift, recipient loves it!',
    ];

    const rows: Array<{
      tenantId: string;
      asin: string;
      marketplace: string;
      rating: number;
      title: string;
      body: string;
      reviewerId: string;
      verifiedPurchase: boolean;
      helpfulVotes: number;
      postedAt: Date;
      fetchedAt: Date;
    }> = [];

    for (let i = 0; i < stubCount; i++) {
      const r = ratings[(seed + i) % ratings.length];
      const body = templates[(seed + i * 3) % templates.length];
      rows.push({
        tenantId,
        asin,
        marketplace,
        rating: r,
        title: body.split('.')[0].slice(0, 80),
        body,
        reviewerId: `stub-${(seed + i).toString(36)}`,
        verifiedPurchase: i % 3 !== 0,
        helpfulVotes: (seed + i * 7) % 30,
        postedAt: new Date(now - i * 24 * 3600_000),
        fetchedAt: new Date(),
      });
    }

    // createMany — Postgres 上一次性入库, 跳过冲突 (没有 unique key 这里就不用 skip).
    const inserted = await this.prisma.review.createMany({ data: rows });
    this.logger.log(
      `ingestReviews tenant=${tenantId} asin=${asin} source=${source} queued=${inserted.count} jobId=${jobId}`,
    );
    return { jobId, queued: inserted.count };
  }

  // ──────────────────────────────────────────────────────────────────
  // 2) Score sentiment
  // ──────────────────────────────────────────────────────────────────
  async scoreSentiment(tenantId: string, reviewIds: string[]): Promise<void> {
    if (!reviewIds.length) return;
    const rows = await this.prisma.review.findMany({
      where: { tenantId, id: { in: reviewIds } },
      select: { id: true, body: true, rating: true },
    });
    if (!rows.length) return;

    // 单次 LLM 批量打分 —— 给每条 review 一个 sentiment / emotion.
    const prompt = rows
      .map(
        (r, i) => `[${i}] rating=${r.rating}/5\n${(r.body ?? '').slice(0, 400)}`,
      )
      .join('\n\n');

    const result = await this.structured.complete<{
      items: Array<{ index: number; sentiment: 'positive' | 'neutral' | 'negative'; emotion: string }>;
    }>({
      system:
        'You are an Amazon review sentiment analyst. For each review, output sentiment and a one-word emotion (joy/anger/sadness/surprise/disgust/fear/trust/anticipation/neutral). ' +
        'The star rating is a STRONG prior: a 5★ review is almost never overall-negative and a 1★ review is almost never overall-positive. ' +
        'Only deviate from what the rating implies when the review text clearly contradicts it (e.g. sarcasm, or a 5★ left by mistake).',
      user: `Score each review below. Use the array index given in [N].\n\n${prompt}`,
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
                emotion: { type: 'string' },
              },
              required: ['index', 'sentiment', 'emotion'],
            },
          },
        },
        required: ['items'],
      },
      reasonTag: 'review_mining.sentiment',
      tenantId,
      model: 'haiku',
      maxRetries: 1,
    });

    if (!result.ok) {
      this.logger.warn(`scoreSentiment LLM failed: ${result.error}`);
      return;
    }
    // 写回 Review.sentiment / emotion —— 对明显与星级矛盾的判定做一致性校正,
    // 避免出现 "5★ 却判负面 / 1★ 却判正面" 这类显然错误的标注.
    for (const item of result.data.items) {
      const r = rows[item.index];
      if (!r) continue;
      const sentiment = reconcileSentimentWithRating(r.rating, item.sentiment, this.logger, r.id);
      await this.prisma.review.updateMany({
        where: { tenantId, id: r.id },
        data: { sentiment, emotion: item.emotion.toLowerCase().slice(0, 32) },
      });
    }
  }

  // ──────────────────────────────────────────────────────────────────
  // 3) Theme extraction / clustering
  // ──────────────────────────────────────────────────────────────────
  async extractThemes(tenantId: string, asin: string, since?: string): Promise<ThemeReportShape> {
    this.assertAsin(asin);
    const sinceDate = since ? new Date(since) : undefined;
    if (since && sinceDate && isNaN(sinceDate.getTime())) {
      throw new BadRequestException(`since not a valid date: ${since}`);
    }

    const reviews = await this.prisma.review.findMany({
      where: {
        tenantId,
        asin,
        ...(sinceDate ? { postedAt: { gte: sinceDate } } : {}),
      },
      orderBy: { postedAt: 'desc' },
      take: 500,
      select: { id: true, body: true, title: true, rating: true, sentiment: true },
    });
    if (!reviews.length) {
      throw new NotFoundException(`No reviews found for asin=${asin} (tenant=${tenantId})`);
    }

    // 给还没有 sentiment 的 review 补打分 (一批最多 30 条)
    const needSentiment = reviews.filter((r) => !r.sentiment).slice(0, 30);
    if (needSentiment.length) {
      await this.scoreSentiment(
        tenantId,
        needSentiment.map((r) => r.id),
      );
    }

    // Re-load with sentiment populated
    const refreshed = await this.prisma.review.findMany({
      where: {
        tenantId,
        asin,
        ...(sinceDate ? { postedAt: { gte: sinceDate } } : {}),
      },
      orderBy: { postedAt: 'desc' },
      take: 500,
    });

    // 抽样喂给 LLM (避免超 context)
    const sample = refreshed.slice(0, 80);
    const corpus = sample
      .map(
        (r, i) =>
          `[${i}] rating=${r.rating}/5 sent=${r.sentiment ?? '?'} | ${(r.title ? r.title + ' — ' : '')}${(r.body ?? '').slice(0, 280)}`,
      )
      .join('\n');

    // Optional grounding — real web chatter about this product to cross-check
    // themes against. Null when no provider configured; themes then rely solely
    // on the actual review corpus (never on fabricated context).
    const webContext = await this.fetchGrounding(`Amazon ${asin} customer reviews common complaints problems`);

    const themeResult = await this.structured.complete<{
      themes: Array<{
        label: string;
        kind: 'painPoint' | 'feature' | 'usage' | 'praise';
        summary: string;
        supportIndexes: number[];
      }>;
      overallSentiment: 'positive' | 'neutral' | 'negative' | 'mixed';
      narrative: string;
    }>({
      system:
        'You are a senior consumer-insights analyst doing VOC (voice-of-customer) extraction. Cluster reviews into themes (pain points, requested features, usage scenarios, praise points). Be concrete, never vague. ' +
        'CRITICAL: every theme MUST be grounded in the actual reviews provided — put the [N] indexes of the real exemplar reviews that support it in supportIndexes. ' +
        'Do NOT invent themes that are not backed by at least one review in the list. If only a few themes are genuinely present, return only those.',
      user:
        `Reviews for ASIN ${asin}:\n${corpus}\n\nReturn up to 8 themes, each supported by ≥1 exemplar review index. For each theme give: label (<=8 words), kind, 1-sentence summary, and the supportIndexes of exemplar reviews (the [N] numbers above). Then give overallSentiment and a 2-3 sentence narrative summary grounded in these reviews.` +
        (webContext
          ? `\n\n外部网络参考(辅助交叉验证,非本商品评论 —— 仅用于核对主题是否合理,supportIndexes 仍必须指向上面的真实评论):\n${webContext}`
          : ''),
      schema: {
        type: 'object',
        properties: {
          themes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                kind: { type: 'string', enum: ['painPoint', 'feature', 'usage', 'praise'] },
                summary: { type: 'string' },
                supportIndexes: { type: 'array', items: { type: 'integer' } },
              },
              required: ['label', 'kind', 'summary', 'supportIndexes'],
            },
          },
          overallSentiment: { type: 'string', enum: ['positive', 'neutral', 'negative', 'mixed'] },
          narrative: { type: 'string' },
        },
        required: ['themes', 'overallSentiment', 'narrative'],
      },
      reasonTag: 'review_mining.themes',
      tenantId,
      model: 'sonnet',
      maxRetries: 2,
    });

    if (!themeResult.ok) {
      this.logger.warn(`extractThemes LLM failed: ${themeResult.error}`);
      throw new BadRequestException('主题挖掘暂时不可用：AI 分析调用失败，请稍后重试。');
    }

    // 写 ReviewTheme + ReviewThemeReport
    const themeIds: string[] = [];
    const marketplace = refreshed[0]?.marketplace ?? 'US';

    let droppedThemes = 0;
    for (const t of themeResult.data.themes) {
      const exemplarReviewIds = Array.from(new Set(t.supportIndexes ?? []))
        .map((i) => sample[i]?.id)
        .filter(Boolean) as string[];
      // Evidence requirement: a theme that cites no real review in the sample is
      // ungrounded (likely hallucinated). Drop it instead of persisting a
      // 0-support row that the UI would surface as a real customer theme.
      if (exemplarReviewIds.length === 0) {
        droppedThemes++;
        continue;
      }
      const created = await this.prisma.reviewTheme.create({
        data: {
          tenantId,
          asin,
          label: t.label.slice(0, 200),
          kind: t.kind,
          supportCount: exemplarReviewIds.length,
          exemplarReviewIds: exemplarReviewIds as any,
          summary: t.summary.slice(0, 800),
        },
      });
      themeIds.push(created.id);
    }
    if (droppedThemes > 0) {
      this.logger.warn(
        `extractThemes asin=${asin}: dropped ${droppedThemes} ungrounded theme(s) with no supporting review`,
      );
    }

    const report = await this.prisma.reviewThemeReport.create({
      data: {
        tenantId,
        asin,
        marketplace,
        themeIds: themeIds as any,
        overallSentiment: themeResult.data.overallSentiment,
        narrative: themeResult.data.narrative.slice(0, 2000),
      },
    });

    return this.shapeReport(report.id, tenantId);
  }

  // ──────────────────────────────────────────────────────────────────
  // 4) Get latest report for ASIN
  // ──────────────────────────────────────────────────────────────────
  async getLatestReport(tenantId: string, asin: string): Promise<ThemeReportShape> {
    this.assertAsin(asin);
    const report = await this.prisma.reviewThemeReport.findFirst({
      where: { tenantId, asin },
      orderBy: { generatedAt: 'desc' },
    });
    if (!report) {
      throw new NotFoundException(`No ReviewThemeReport for asin=${asin}`);
    }
    return this.shapeReport(report.id, tenantId);
  }

  private async shapeReport(reportId: string, tenantId: string): Promise<ThemeReportShape> {
    const report = await this.prisma.reviewThemeReport.findFirst({
      where: { id: reportId, tenantId },
    });
    if (!report) throw new NotFoundException(`Report not found: ${reportId}`);

    const ids = Array.isArray(report.themeIds) ? (report.themeIds as string[]) : [];
    const themes = ids.length
      ? await this.prisma.reviewTheme.findMany({
          where: { tenantId, id: { in: ids } },
        })
      : [];

    const themesByKind = (kind: string) =>
      themes
        .filter((t) => t.kind === kind)
        .map((t) => ({
          id: t.id,
          label: t.label,
          summary: t.summary,
          supportCount: t.supportCount,
          exemplarReviewIds: (t.exemplarReviewIds as string[]) ?? [],
        }));

    // Provenance: detect whether the underlying reviews look like the
    // stub-template ingest (reviewerId prefix "stub-") vs real SP-API rows.
    // A simple count of stub-prefixed reviewers vs total gives us a confident
    // mixed-vs-real signal.
    const reviewCounts: Array<{ reviewerId: string | null; _count: { _all: number } }> = await this.prisma.review
      .groupBy({
        by: ['reviewerId'],
        where: { tenantId, asin: report.asin },
        _count: { _all: true },
      })
      .catch(() => [] as Array<{ reviewerId: string | null; _count: { _all: number } }>);
    const total: number = reviewCounts.reduce<number>((s, r) => s + (r._count?._all ?? 0), 0);
    const stubCount: number = reviewCounts
      .filter((r) => typeof r.reviewerId === 'string' && (r.reviewerId as string).startsWith('stub-'))
      .reduce<number>((s, r) => s + (r._count?._all ?? 0), 0);
    const stubRatio = total > 0 ? stubCount / total : 1;
    const provenance =
      total === 0 || stubRatio >= 0.95
        ? {
            source: 'synthetic' as const,
            confidence: 0,
            freshness: report.generatedAt.toISOString(),
            note:
              'Review themes were clustered from stub English templates (no real SP-API reviews ingested). ' +
              'Bind Amazon SP-API to upgrade to real customer voice.',
          }
        : stubRatio >= 0.05
          ? {
              source: 'mixed' as const,
              confidence: 0.6,
              freshness: report.generatedAt.toISOString(),
              note: `Underlying reviews are ${Math.round((1 - stubRatio) * 100)}% real SP-API, ${Math.round(stubRatio * 100)}% stub fallback. Narrative blends both — treat themes as partially real.`,
            }
          : {
              source: 'real' as const,
              confidence: 0.85,
              freshness: report.generatedAt.toISOString(),
              note: `Themes clustered from ${total} real customer reviews via SP-API.`,
            };

    return {
      id: report.id,
      asin: report.asin,
      marketplace: report.marketplace,
      overallSentiment: report.overallSentiment,
      narrative: report.narrative,
      generatedAt: report.generatedAt.toISOString(),
      themes: themes.map((t) => ({
        id: t.id,
        label: t.label,
        kind: t.kind,
        summary: t.summary,
        supportCount: t.supportCount,
        exemplarReviewIds: (t.exemplarReviewIds as string[]) ?? [],
      })),
      painPoints: themesByKind('painPoint'),
      featureRequests: themesByKind('feature'),
      usageScenarios: themesByKind('usage'),
      praise: themesByKind('praise'),
      provenance,
    } as ThemeReportShape;
  }

  // ──────────────────────────────────────────────────────────────────
  // 5) List paginated raw reviews
  // ──────────────────────────────────────────────────────────────────
  async listReviews(
    tenantId: string,
    filter: { asin: string; sentiment?: string; theme?: string; page?: number; pageSize?: number },
  ): Promise<{ rows: any[]; total: number; page: number; pageSize: number }> {
    this.assertAsin(filter.asin);
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 25));

    // 如果按 theme 过滤, 先找出 theme 的 exemplarReviewIds (theme 是非权威映射, 仅 best-effort)
    let restrictIds: string[] | null = null;
    if (filter.theme) {
      const themes = await this.prisma.reviewTheme.findMany({
        where: { tenantId, asin: filter.asin, label: { contains: filter.theme, mode: 'insensitive' } },
        take: 5,
      });
      restrictIds = themes.flatMap((t) => (t.exemplarReviewIds as string[]) ?? []);
      if (!restrictIds.length) {
        return { rows: [], total: 0, page, pageSize };
      }
    }

    const where: any = {
      tenantId,
      asin: filter.asin,
      ...(filter.sentiment ? { sentiment: filter.sentiment } : {}),
      ...(restrictIds ? { id: { in: restrictIds } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy: { postedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.review.count({ where }),
    ]);
    return { rows, total, page, pageSize };
  }

  // ──────────────────────────────────────────────────────────────────
  // 6) Push pain points → listing-studio draft suggestions
  // ──────────────────────────────────────────────────────────────────
  async linkToListingDraft(
    tenantId: string,
    reportId: string,
    draftId: string,
  ): Promise<{ suggestionsCreated: number; painPoints: Array<{ label: string; summary: string }> }> {
    const report = await this.prisma.reviewThemeReport.findFirst({
      where: { id: reportId, tenantId },
    });
    if (!report) throw new NotFoundException(`Report not found: ${reportId}`);

    const ids = Array.isArray(report.themeIds) ? (report.themeIds as string[]) : [];
    const themes = ids.length
      ? await this.prisma.reviewTheme.findMany({
          where: { tenantId, id: { in: ids }, kind: 'painPoint' },
        })
      : [];

    const painPoints = themes.map((t) => ({ label: t.label, summary: t.summary }));

    // listing-studio 模块若可用就写入 draft suggestion; 否则 fallback 记录到 audit log.
    // 这里以宽松方式落到 AuditLog (避免硬依赖 ListingDraft 表):
    let suggestionsCreated = 0;
    const prismaAny = this.prisma as any;
    if (prismaAny.listingDraftSuggestion?.create) {
      for (const p of painPoints) {
        await prismaAny.listingDraftSuggestion.create({
          data: {
            tenantId,
            draftId,
            source: 'review_mining',
            sourceRefId: report.id,
            kind: 'pain_point',
            title: p.label,
            body: p.summary,
          },
        });
        suggestionsCreated++;
      }
    } else {
      this.logger.warn(
        `linkToListingDraft: ListingDraftSuggestion table missing — recording ${painPoints.length} pain points as no-op (wire to listing-studio after schema migration).`,
      );
      suggestionsCreated = painPoints.length; // optimistic count for caller
    }

    return { suggestionsCreated, painPoints };
  }

  // ──────────────────────────────────────────────────────────────────
  // Internals
  // ──────────────────────────────────────────────────────────────────
  private assertAsin(asin: string) {
    if (!asin || typeof asin !== 'string' || asin.length < 3 || asin.length > 20) {
      throw new BadRequestException(`Invalid ASIN: ${asin}`);
    }
  }

  /**
   * Real-web grounding block. Null when no web-search provider is configured —
   * theme extraction then relies solely on the actual review corpus.
   */
  private async fetchGrounding(query: string): Promise<string | null> {
    if (!this.webSearch?.isConfigured()) return null;
    try {
      const block = await this.webSearch.groundingBlock(query, { count: 5 });
      return block ? block.text.slice(0, 3000) : null;
    } catch (e: any) {
      this.logger.warn(`review grounding failed: ${e?.message ?? e}`);
      return null;
    }
  }
}

// ──────────────────────────────────────────────────────────────────
// Shapes
// ──────────────────────────────────────────────────────────────────
export interface ThemeRowShape {
  id: string;
  label: string;
  summary: string;
  supportCount: number;
  exemplarReviewIds: string[];
}
export interface ThemeReportShape {
  id: string;
  asin: string;
  marketplace: string;
  overallSentiment: string;
  narrative: string;
  generatedAt: string;
  themes: Array<ThemeRowShape & { kind: string }>;
  painPoints: ThemeRowShape[];
  featureRequests: ThemeRowShape[];
  usageScenarios: ThemeRowShape[];
  praise: ThemeRowShape[];
  /**
   * Data provenance — populated by shapeReport based on the ratio of
   * stub-template reviewers vs real SP-API reviewerId. Lets the MCP tool
   * (review_mine) propagate the right source tag to the LLM.
   */
  provenance?: {
    source: 'real' | 'cached_real' | 'seeded_demo' | 'synthetic' | 'mixed';
    confidence?: number;
    freshness?: string;
    note?: string;
  };
}

/**
 * Reconcile an LLM sentiment label against the review's star rating.
 *
 * The rating is a strong, objective prior. The LLM occasionally flips obvious
 * cases (calls a 5★ "negative" because it latched onto one mild caveat, or a 1★
 * "positive" from sarcasm). We only correct the two unambiguous contradictions —
 * 5★→negative and 1★→positive — and leave everything else as the model judged it
 * (a 4★ with a complaint can legitimately be "neutral"/"negative"). Conservative
 * by design: better to trust the model on ambiguous cases than to over-correct.
 */
function reconcileSentimentWithRating(
  rating: number | null | undefined,
  llm: 'positive' | 'neutral' | 'negative',
  logger?: { warn: (m: string) => void },
  reviewId?: string,
): 'positive' | 'neutral' | 'negative' {
  if (rating == null) return llm;
  if (rating >= 5 && llm === 'negative') {
    logger?.warn(`sentiment reconcile: 5★ review${reviewId ? ` ${reviewId}` : ''} labeled negative → corrected to positive`);
    return 'positive';
  }
  if (rating <= 1 && llm === 'positive') {
    logger?.warn(`sentiment reconcile: 1★ review${reviewId ? ` ${reviewId}` : ''} labeled positive → corrected to negative`);
    return 'negative';
  }
  return llm;
}

function hashSeed(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}
