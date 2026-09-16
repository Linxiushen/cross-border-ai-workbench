import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import {
  CreateScanDto,
  GenerateBriefDto,
  OpportunityFiltersDto,
  PromoteToWatchlistDto,
} from './dto/opportunity-finder.dto';
import { OpportunityPipelineService } from './agentic/opportunity-pipeline.service';
import { isSyntheticHarvest, SYNTHETIC_TAG } from './agentic/scoring';

/**
 * OpportunityFinderService — Niche / Opportunity finder with AI scoring.
 *
 * ─── Canonical score scale ────────────────────────────────────────────────
 *   OpportunityNiche.scoreOverall / scoreDemand / scoreCompetition /
 *   scoreSeasonality / scoreBarrier are 0..1 floats in the DB. The web UI is
 *   responsible for multiplying by 100 for display. Some legacy seed rows
 *   were written as 0..100 ints; every read path that surfaces scores
 *   applies a defensive `> 1.5 → /100` normalization (see `normalizeScore`).
 * ──────────────────────────────────────────────────────────────────────────
 *
 * Pipeline:
 *   1. createScan() persists an OpportunityScan row (status=queued)
 *   2. runScan() scrapes/simulates marketplace ASINs → AsinSnapshot rows
 *      (heuristic seed; if amazon-sp-api is configured we'd swap in real
 *       catalog API calls — kept as a deterministic mock fallback so the
 *       module works out of the box without external creds.)
 *   3. scoreNiches() clusters ASINs into niches + asks the LLM (via
 *      StructuredOutputService) to give 4-axis scores + rationale.
 *   4. generateBrief() produces a customer-avatar / competitor-weakness /
 *      USP brief for a specific OpportunityNiche.
 *   5. promoteToWatchlist() copies the niche's top ASINs into the
 *      cross-module WatchlistItem table.
 *
 * Tenant scoping is enforced on EVERY query — we never trust the controller
 * to pass a tenantId without checking that the target row belongs to it.
 */
@Injectable()
export class OpportunityFinderService {
  private readonly logger = new Logger(OpportunityFinderService.name);

  // In-flight runScan promises keyed by scanId. createScan fire-and-forgets a
  // background run; a synchronous caller (e.g. the opportunity_scan MCP tool)
  // that also calls runScan(scanId) must NOT start a second concurrent run —
  // both runs deleteMany() the scan's snapshots/niches at entry and would race,
  // double-charging the LLM pipeline and corrupting each other's rows. Instead
  // we coalesce onto the existing in-flight promise so the second caller awaits
  // the same single run to completion before reading the results.
  private readonly inFlightRuns = new Map<string, Promise<{ nicheCount: number; asinCount: number }>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
    // Optional so unit tests that import only OpportunityFinderService can
    // continue to construct it with `new OpportunityFinderService(prisma, structured)`.
    // In normal Nest DI this is always provided by OpportunityFinderModule.
    @Optional() private readonly pipeline?: OpportunityPipelineService,
  ) {}

  // ──────────────────────────────────────────────────────────
  //  createScan
  // ──────────────────────────────────────────────────────────
  async createScan(tenantId: string, userId: string, dto: CreateScanDto) {
    if (!dto.seedQuery && !dto.category) {
      throw new BadRequestException('seedQuery 或 category 至少要填一个');
    }
    const scan = await this.prisma.opportunityScan.create({
      data: {
        tenantId,
        userId,
        seedQuery: dto.seedQuery ?? null,
        category: dto.category ?? null,
        marketplace: dto.marketplace,
        filters: (dto.filters ?? {}) as any,
        status: 'queued',
      },
    });
    // Best-effort fire-and-forget — caller can also poll/re-trigger via runScan.
    // We don't await: avoids 30s HTTP timeouts on cold scans.
    this.runScan(scan.id).catch((e) => {
      this.logger.error(`runScan ${scan.id} background failed: ${e.message}`);
    });
    return scan;
  }

  // ──────────────────────────────────────────────────────────
  //  listScans — with top niches join
  // ──────────────────────────────────────────────────────────
  async listScans(tenantId: string, limit = 30, cursor?: string) {
    const scans = await this.prisma.opportunityScan.findMany({
      where: { tenantId, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    if (scans.length === 0) return { items: [], nextCursor: null };

    const scanIds = scans.map((s) => s.id);
    const niches = await this.prisma.opportunityNiche.findMany({
      where: { tenantId, scanId: { in: scanIds } },
      orderBy: { scoreOverall: 'desc' },
    });
    const byScan = new Map<string, typeof niches>();
    for (const n of niches) {
      if (!byScan.has(n.scanId)) byScan.set(n.scanId, [] as any);
      byScan.get(n.scanId)!.push(n);
    }
    const items = scans.map((s) => ({
      ...s,
      // Defensive normalization — see top-of-file canonical-scale note.
      topNiches: (byScan.get(s.id) ?? []).slice(0, 3).map(normalizeNiche),
    }));
    return {
      items,
      nextCursor: scans.length === limit ? scans[scans.length - 1].id : null,
    };
  }

  // ──────────────────────────────────────────────────────────
  //  getStats — tenant-scoped KPI aggregate for the overview page
  //  Returns ALL counters in a single round-trip so the web client
  //  doesn't have to derive them from scans[].topNiches (which was
  //  fragile and produced 0/0/0/0 when listScans omitted topNiches).
  // ──────────────────────────────────────────────────────────
  async getStats(tenantId: string): Promise<{
    totalNiches: number;
    highScoreNiches: number;
    watchlistCount: number;
    scans7d: number;
    avgScore: number;
    recentNiches: Array<{
      id: string;
      label: string;
      scoreOverall: number;
      scanId: string;
    }>;
  }> {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [
      totalNiches,
      highScoreNiches,
      watchlistCount,
      scans7d,
      avgAgg,
      recentNiches,
    ] = await Promise.all([
      this.prisma.opportunityNiche.count({ where: { tenantId } }),
      // High-score: 0.8 on canonical 0..1, OR 80 on legacy 0..100 (defensive,
      // matches normalizeScore's > 1.5 threshold).
      this.prisma.opportunityNiche.count({
        where: {
          tenantId,
          OR: [{ scoreOverall: { gte: 0.8, lte: 1 } }, { scoreOverall: { gte: 80 } }],
        },
      }),
      this.prisma.opportunityWatchlistItem.count({ where: { tenantId } }),
      this.prisma.opportunityScan.count({
        where: { tenantId, createdAt: { gte: sevenDaysAgo } },
      }),
      this.prisma.opportunityNiche.aggregate({
        where: { tenantId },
        _avg: { scoreOverall: true },
      }),
      this.prisma.opportunityNiche.findMany({
        where: { tenantId },
        orderBy: { scoreOverall: 'desc' },
        take: 8,
        select: {
          id: true,
          label: true,
          scoreOverall: true,
          scanId: true,
        },
      }),
    ]);

    // Defensive normalization: if avg > 1.5 we know legacy 0..100 rows are
    // contaminating the aggregate; bring it back to canonical 0..1 so the UI's
    // `Math.round(avgScore * 100)` produces 0..100 instead of 6988%.
    const rawAvg =
      typeof avgAgg._avg.scoreOverall === 'number' && !Number.isNaN(avgAgg._avg.scoreOverall)
        ? avgAgg._avg.scoreOverall
        : 0;
    const avgScore = normalizeScore(rawAvg);

    return {
      totalNiches,
      highScoreNiches,
      watchlistCount,
      scans7d,
      avgScore, // 0..1 (web 端自己 *100 取整, 与现有 KpiCard 保持一致)
      recentNiches: recentNiches.map((n) => ({
        ...n,
        scoreOverall: normalizeScore(n.scoreOverall),
      })),
    };
  }

  async getScan(tenantId: string, scanId: string) {
    const scan = await this.prisma.opportunityScan.findFirst({
      where: { id: scanId, tenantId },
    });
    if (!scan) throw new NotFoundException('scan not found');
    const niches = await this.prisma.opportunityNiche.findMany({
      where: { tenantId, scanId },
      orderBy: { scoreOverall: 'desc' },
    });
    const snapshotCount = await this.prisma.asinSnapshot.count({
      where: { tenantId, scanId },
    });

    // Provenance tagging: the candidate ASIN harvester is a Math.random
    // synthesizer unless a real Keepa/SP-API integration is wired in.
    // We detect "real" by presence of a non-null asinHarvestSource on the
    // scan row (set by the pipeline when it used a real provider). Absent →
    // synthetic. This is conservative — false positives (real flagged as
    // synth) just make the LLM hedge; false negatives (synth flagged as
    // real) cause confident fabrication, which is what we're fixing.
    //
    // THIRD state: the agentic pipeline grounds each niche's axis scores / brief
    // in live web search and stamps scoreBreakdown.provenance = 'mixed' (real-web
    // judgments over still-synthetic ASIN snapshots). Surface that so a
    // web-grounded scan isn't mislabeled as fully fabricated. We read it off the
    // top niche (the list is ordered scoreOverall desc).
    const freshness = (scan.finishedAt ?? scan.startedAt ?? scan.createdAt ?? new Date()).toISOString();
    const harvestSource = (scan as any).asinHarvestSource as string | undefined;
    const topNicheProvenanceSource = (() => {
      const breakdown = (niches[0] as any)?.scoreBreakdown;
      const src = breakdown?.provenance?.source;
      return typeof src === 'string' ? src : undefined;
    })();
    let provenance:
      | { source: 'real'; freshness: string; confidence: number; note: string }
      | { source: 'mixed'; freshness: string; confidence: number; note: string }
      | { source: 'synthetic'; freshness: string; confidence: number; note: string };
    if (harvestSource && harvestSource !== 'synth') {
      provenance = {
        source: 'real',
        freshness,
        confidence: 0.8,
        note: `ASIN candidates harvested via ${harvestSource}; niche scores reflect real catalog data.`,
      };
    } else if (topNicheProvenanceSource === 'mixed') {
      provenance = {
        source: 'mixed',
        freshness,
        confidence: 0.5,
        note:
          'Niche axis scores & briefs are grounded in live web search; candidate ASIN snapshots are still synthetic (no Keepa / SP-API key wired). ' +
          'Treat market/demand/competition signals as real-web-derived, but individual ASIN/BSR/price figures as placeholders. Bind Amazon SP-API + Keepa for a real catalog.',
      };
    } else {
      provenance = {
        source: 'synthetic',
        confidence: 0,
        freshness,
        note:
          'ASIN candidates were synthesized via Math.random (no Keepa / SP-API key wired). ' +
          'Niche scores reflect LLM judgments over synthesized inputs. Bind Amazon SP-API + Keepa to upgrade to real-source data.',
      };
    }

    // Defensive normalization to canonical 0..1 — see top-of-file note.
    return { scan, niches: niches.map(normalizeNiche), snapshotCount, provenance };
  }

  // ──────────────────────────────────────────────────────────
  //  runScan — primary entry point.
  //
  //  Delegates to the new 7-stage OpportunityPipelineService when available
  //  (always, in production Nest DI); falls back to the legacy quick-path
  //  (synthetic ASINs + scoreNiches LLM call) if the pipeline is unavailable
  //  or throws. The quick-path keeps the module functional for unit tests
  //  that construct the service without the pipeline + as last-resort
  //  graceful degradation if a pipeline stage hits an unrecoverable error.
  //
  //  Idempotent: re-running clears prior asinSnapshots/niches for the scan
  //  (both the pipeline and the fallback path do this at entry).
  // ──────────────────────────────────────────────────────────
  async runScan(scanId: string): Promise<{ nicheCount: number; asinCount: number }> {
    // Concurrency guard: if a run for this scan is already in flight (e.g. the
    // background run kicked off by createScan), await it instead of starting a
    // second concurrent pipeline that would race on the deleteMany() at entry.
    const existing = this.inFlightRuns.get(scanId);
    if (existing) return existing;

    const run = this.runScanInternal(scanId).finally(() => {
      this.inFlightRuns.delete(scanId);
    });
    this.inFlightRuns.set(scanId, run);
    return run;
  }

  private async runScanInternal(scanId: string): Promise<{ nicheCount: number; asinCount: number }> {
    const scan = await this.prisma.opportunityScan.findUnique({
      where: { id: scanId },
    });
    if (!scan) throw new NotFoundException('scan not found');
    await this.prisma.opportunityScan.update({
      where: { id: scanId },
      data: { status: 'running', startedAt: new Date() },
    });

    // ─── Preferred path: the new agentic pipeline ─────────────
    if (this.pipeline) {
      try {
        const result = await this.pipeline.runPipeline({
          scanId,
          tenantId: scan.tenantId,
          userId: scan.userId,
          seedQuery: scan.seedQuery,
          category: scan.category,
          marketplace: scan.marketplace,
          filters: (scan.filters ?? {}) as OpportunityFiltersDto,
        });
        await this.prisma.opportunityScan.update({
          where: { id: scanId },
          data: { status: 'done', finishedAt: new Date() },
        });
        return { nicheCount: result.nicheCount, asinCount: result.asinCount };
      } catch (pipelineErr: any) {
        // The pipeline already published an opportunity.scan.failed event and
        // closed its AgentRunTrace span. Log and fall through to the legacy
        // quick-path so the demo doesn't dead-end.
        this.logger.error(
          `pipeline failed for ${scanId}, falling back to legacy quick-path: ${pipelineErr.message}`,
        );
      }
    }

    // ─── Legacy fallback path ────────────────────────────────
    try {
      // 清理上一次的 asin / niche，保证 re-run 幂等
      await this.prisma.$transaction([
        this.prisma.asinSnapshot.deleteMany({ where: { scanId, tenantId: scan.tenantId } }),
        this.prisma.opportunityNiche.deleteMany({ where: { scanId, tenantId: scan.tenantId } }),
      ]);

      const filters = (scan.filters ?? {}) as OpportunityFiltersDto;
      const seed = scan.seedQuery ?? scan.category ?? 'general';
      const candidates = this.generateCandidateAsins(seed, filters);

      // 持久化 snapshots（批量 createMany）
      const now = new Date();
      await this.prisma.asinSnapshot.createMany({
        data: candidates.map((c) => ({
          tenantId: scan.tenantId,
          scanId: scan.id,
          asin: c.asin,
          title: c.title,
          bsr: c.bsr,
          priceCents: c.priceCents,
          reviewCount: c.reviewCount,
          rating: c.rating,
          estimatedRevenueCents: c.estimatedRevenueCents,
          takenAt: now,
        })),
      });

      // niche clustering + scoring
      const niches = await this.scoreNiches(scan.id);

      await this.prisma.opportunityScan.update({
        where: { id: scanId },
        data: { status: 'done', finishedAt: new Date() },
      });
      return { nicheCount: niches.length, asinCount: candidates.length };
    } catch (e: any) {
      this.logger.error(`runScan ${scanId} failed: ${e.message}`);
      await this.prisma.opportunityScan.update({
        where: { id: scanId },
        data: { status: 'failed', finishedAt: new Date() },
      });
      throw e;
    }
  }

  // ──────────────────────────────────────────────────────────
  //  scoreNiches — LLM clusters ASINs + scores each niche
  // ──────────────────────────────────────────────────────────
  async scoreNiches(scanId: string) {
    const scan = await this.prisma.opportunityScan.findUnique({ where: { id: scanId } });
    if (!scan) throw new NotFoundException('scan not found');

    const snapshots = await this.prisma.asinSnapshot.findMany({
      where: { scanId, tenantId: scan.tenantId },
      orderBy: { estimatedRevenueCents: 'desc' },
    });
    if (snapshots.length === 0) return [];

    const seed = scan.seedQuery ?? scan.category ?? 'unknown';

    // Heuristic pre-clustering by shared title token (fallback if LLM unavailable)
    const fallbackClusters = this.heuristicClusters(snapshots);

    const llmInput = {
      seed,
      marketplace: scan.marketplace,
      asins: snapshots.slice(0, 60).map((s) => ({
        asin: s.asin,
        title: s.title,
        bsr: s.bsr,
        priceCents: s.priceCents,
        reviewCount: s.reviewCount,
        rating: s.rating,
        revenueCents: s.estimatedRevenueCents,
      })),
    };

    const llm = await this.structured.complete<{
      niches: Array<{
        label: string;
        asins: string[];
        scoreDemand: number;
        scoreCompetition: number;
        scoreSeasonality: number;
        scoreBarrier: number;
        scoreOverall: number;
        rationale: string;
      }>;
    }>({
      system:
        '你是资深亚马逊选品分析师。请把给定 ASIN 聚类为 2-5 个相关 niche，' +
        '对每个 niche 给出 0..1 的四维评分(demand / competition / seasonality / barrier)' +
        '+ 综合 scoreOverall。rationale 用中文一句话给出理由(<=80 字)。' +
        'competition 评分: 评论越少+评分波动越大 → 越好做 → 分数越高。' +
        'barrier 评分: 资质/认证/工艺难度越低 → 越好做 → 分数越高。' +
        (isSyntheticHarvest()
          ? '\n注意:输入竞品为合成占位数据,评分仅用于方法演示、不代表真实市场,rationale 请措辞为"示意"。'
          : ''),
      user: JSON.stringify(llmInput).slice(0, 12000),
      model: 'sonnet',
      reasonTag: 'opportunity_finder_score',
      tenantId: scan.tenantId,
      userId: scan.userId,
      schema: {
        type: 'object',
        properties: {
          niches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                asins: { type: 'array', items: { type: 'string' } },
                scoreDemand: { type: 'number' },
                scoreCompetition: { type: 'number' },
                scoreSeasonality: { type: 'number' },
                scoreBarrier: { type: 'number' },
                scoreOverall: { type: 'number' },
                rationale: { type: 'string' },
              },
              required: [
                'label',
                'asins',
                'scoreDemand',
                'scoreCompetition',
                'scoreSeasonality',
                'scoreBarrier',
                'scoreOverall',
                'rationale',
              ],
            },
          },
        },
        required: ['niches'],
      },
    });

    const niches = llm.ok && llm.data.niches.length > 0
      ? llm.data.niches
      : fallbackClusters;

    // 批量插入
    const created = await this.prisma.$transaction(
      niches.map((n) =>
        this.prisma.opportunityNiche.create({
          data: {
            tenantId: scan.tenantId,
            scanId: scan.id,
            label: n.label.slice(0, 200),
            asinIds: n.asins as any,
            scoreOverall: clamp01(n.scoreOverall),
            scoreDemand: clamp01(n.scoreDemand),
            scoreCompetition: clamp01(n.scoreCompetition),
            scoreSeasonality: clamp01(n.scoreSeasonality),
            scoreBarrier: clamp01(n.scoreBarrier),
            rationale: (isSyntheticHarvest() && n.rationale
              ? `${SYNTHETIC_TAG} ${n.rationale}`
              : (n.rationale ?? '')
            ).slice(0, 1000),
          },
        }),
      ),
    );
    return created.sort((a, b) => b.scoreOverall - a.scoreOverall);
  }

  // ──────────────────────────────────────────────────────────
  //  generateBrief — LLM product-development brief
  // ──────────────────────────────────────────────────────────
  async generateBrief(tenantId: string, nicheId: string, dto: GenerateBriefDto) {
    const niche = await this.prisma.opportunityNiche.findFirst({
      where: { id: nicheId, tenantId },
    });
    if (!niche) throw new NotFoundException('niche not found');

    const asins = (niche.asinIds as string[]) ?? [];
    const snapshots = await this.prisma.asinSnapshot.findMany({
      where: { tenantId, asin: { in: asins } },
      take: 30,
    });

    const llm = await this.structured.complete<{
      avatar: { age: string; gender: string; lifestyle: string; painPoints: string[] };
      painPoints: string[];
      competitorWeaknesses: string[];
      recommendedUSPs: string[];
    }>({
      system:
        '你是跨境电商产品开发顾问。根据给定的 niche 信息和竞品快照，生成一份产品开发 brief。' +
        '客户画像要具体（性别/年龄/生活方式/痛点）；' +
        '竞品弱点要从评分/评论数/价格中归纳；USP 建议要可立刻执行（材质/功能/打包/包装/服务）。' +
        '所有字段都用中文，painPoints 与 competitorWeaknesses 各 3-5 条，USPs 3-5 条。' +
        (isSyntheticHarvest()
          ? '注意:竞品快照为合成占位数据,brief 仅作方法演示,请勿把数字当真实市场结论。'
          : '') +
        (dto.extraConstraints ? `额外约束: ${dto.extraConstraints}` : ''),
      user: JSON.stringify({
        niche: {
          label: niche.label,
          rationale: niche.rationale,
          scores: {
            overall: niche.scoreOverall,
            demand: niche.scoreDemand,
            competition: niche.scoreCompetition,
            seasonality: niche.scoreSeasonality,
            barrier: niche.scoreBarrier,
          },
        },
        competitors: snapshots.map((s) => ({
          asin: s.asin,
          title: s.title,
          rating: s.rating,
          reviewCount: s.reviewCount,
          priceCents: s.priceCents,
        })),
      }).slice(0, 10000),
      model: 'sonnet',
      reasonTag: 'opportunity_finder_brief',
      tenantId,
      schema: {
        type: 'object',
        properties: {
          avatar: {
            type: 'object',
            properties: {
              age: { type: 'string' },
              gender: { type: 'string' },
              lifestyle: { type: 'string' },
              painPoints: { type: 'array', items: { type: 'string' } },
            },
            required: ['age', 'gender', 'lifestyle', 'painPoints'],
          },
          painPoints: { type: 'array', items: { type: 'string' } },
          competitorWeaknesses: { type: 'array', items: { type: 'string' } },
          recommendedUSPs: { type: 'array', items: { type: 'string' } },
        },
        required: ['avatar', 'painPoints', 'competitorWeaknesses', 'recommendedUSPs'],
      },
    });

    // Fallback if LLM unavailable — produce a sensible empty brief so UI still works.
    const data = llm.ok
      ? llm.data
      : {
          avatar: {
            age: '25-44',
            gender: 'mixed',
            lifestyle: '注重性价比与日常便利',
            painPoints: ['现有产品质量不稳定', '价格虚高', '设计单调'],
          },
          painPoints: ['quality variance', 'over-priced', 'limited variants'],
          competitorWeaknesses: ['low avg rating', 'thin packaging', 'no localization'],
          recommendedUSPs: ['更耐用材质', '差异化配色', '本地化说明书'],
        };

    return this.prisma.opportunityBrief.create({
      data: {
        tenantId,
        nicheId,
        avatar: data.avatar as any,
        painPoints: data.painPoints as any,
        competitorWeaknesses: data.competitorWeaknesses as any,
        recommendedUSPs: data.recommendedUSPs as any,
      },
    });
  }

  // ──────────────────────────────────────────────────────────
  //  promoteToWatchlist — 把 niche 的 top ASINs 写入 watchlist_items
  // ──────────────────────────────────────────────────────────
  async promoteToWatchlist(
    tenantId: string,
    userId: string,
    nicheId: string,
    dto: PromoteToWatchlistDto,
  ): Promise<{ itemsCreated: number }> {
    const niche = await this.prisma.opportunityNiche.findFirst({
      where: { id: nicheId, tenantId },
    });
    if (!niche) throw new NotFoundException('niche not found');

    const asins = ((niche.asinIds as string[]) ?? []).slice(0, dto.topN ?? 10);
    if (asins.length === 0) return { itemsCreated: 0 };

    // 去重：已存在的 watchlist asin 跳过
    const existing = await this.prisma.watchlistItem.findMany({
      where: { tenantId, userId, asin: { in: asins } },
      select: { asin: true },
    });
    const existingSet = new Set(existing.map((e) => e.asin));
    const toCreate = asins.filter((a) => !existingSet.has(a));
    if (toCreate.length === 0) return { itemsCreated: 0 };

    const tags = Array.from(new Set([...(dto.tags ?? []), 'opportunity', niche.label.slice(0, 32)]));
    const note = dto.note ?? `From opportunity scan — niche "${niche.label}"`;

    await this.prisma.watchlistItem.createMany({
      data: toCreate.map((asin) => ({
        tenantId,
        userId,
        asin,
        note,
        tags,
      })),
    });
    return { itemsCreated: toCreate.length };
  }

  // ──────────────────────────────────────────────────────────
  //  listAsinSnapshots — paginated
  // ──────────────────────────────────────────────────────────
  async listAsinSnapshots(
    tenantId: string,
    opts: { niche?: string; asin?: string; scanId?: string; limit?: number; cursor?: string },
  ) {
    const limit = opts.limit ?? 50;
    const where: any = { tenantId };
    if (opts.asin) where.asin = opts.asin;
    if (opts.scanId) where.scanId = opts.scanId;
    // niche filter: resolve niche → asinIds, then filter
    if (opts.niche) {
      const niche = await this.prisma.opportunityNiche.findFirst({
        where: { id: opts.niche, tenantId },
      });
      if (!niche) return { items: [], nextCursor: null };
      where.asin = { in: (niche.asinIds as string[]) ?? [] };
    }
    if (opts.cursor) where.id = { lt: opts.cursor };

    const items = await this.prisma.asinSnapshot.findMany({
      where,
      orderBy: { takenAt: 'desc' },
      take: limit,
    });
    return {
      items,
      nextCursor: items.length === limit ? items[items.length - 1].id : null,
    };
  }

  // ──────────────────────────────────────────────────────────
  //  Heuristic helpers (used as LLM fallback + as deterministic seed)
  // ──────────────────────────────────────────────────────────

  /**
   * Generate plausible candidate ASINs to act as the scan's harvested set.
   *
   * In a real deployment this would call amazon-sp-api catalog + Keepa.
   * Here we use a deterministic-ish synthesizer so the module is functional
   * without external credentials — but it also applies the user's filters
   * (minRevenue / maxReviews / price range) so the LLM downstream isn't
   * fed obviously-broken candidates.
   */
  private generateCandidateAsins(
    seed: string,
    filters: OpportunityFiltersDto,
  ): Array<{
    asin: string;
    title: string;
    bsr: number;
    priceCents: number;
    reviewCount: number;
    rating: number;
    estimatedRevenueCents: number;
  }> {
    const max = filters.maxAsins ?? 60;
    const suffixes = ['Pro', 'Mini', 'Max', 'Air', 'Plus', 'Studio', 'Sport', 'Classic', 'Eco', 'Smart'];
    const modifiers = ['for travel', 'for kids', 'for gym', 'wireless', 'rechargeable', 'waterproof', 'premium'];

    const out: Array<any> = [];
    for (let i = 0; i < max * 2 && out.length < max; i++) {
      const reviewCount = Math.floor(20 + Math.random() * 4000);
      const priceCents = Math.floor(900 + Math.random() * 9000);
      const rating = +(3.0 + Math.random() * 2).toFixed(1);
      const bsr = Math.floor(800 + Math.random() * 60_000);
      const monthlyUnits = Math.floor(200 + Math.random() * 6_000);
      const revenue = priceCents * monthlyUnits;

      if (filters.maxReviews != null && reviewCount > filters.maxReviews) continue;
      if (filters.minRating != null && rating < filters.minRating) continue;
      if (filters.priceMinCents != null && priceCents < filters.priceMinCents) continue;
      if (filters.priceMaxCents != null && priceCents > filters.priceMaxCents) continue;
      if (filters.minRevenueCents != null && revenue < filters.minRevenueCents) continue;

      out.push({
        asin: 'B0' + Math.random().toString(36).slice(2, 10).toUpperCase().padEnd(8, '0'),
        title: `${seed} ${suffixes[i % suffixes.length]} ${modifiers[i % modifiers.length]} #${i + 1}`,
        bsr,
        priceCents,
        reviewCount,
        rating,
        estimatedRevenueCents: revenue,
      });
    }
    return out;
  }

  /**
   * Fallback heuristic clustering — used when LLM call fails.
   * Groups by shared first-token in title; assigns naive scores.
   */
  private heuristicClusters(
    snapshots: Array<{
      asin: string;
      title: string;
      reviewCount: number | null;
      rating: number | null;
      estimatedRevenueCents: number | null;
    }>,
  ) {
    const buckets = new Map<string, typeof snapshots>();
    for (const s of snapshots) {
      const key = (s.title ?? '').split(/\s+/)[0]?.toLowerCase() || 'misc';
      if (!buckets.has(key)) buckets.set(key, [] as any);
      buckets.get(key)!.push(s);
    }
    const out: Array<{
      label: string;
      asins: string[];
      scoreDemand: number;
      scoreCompetition: number;
      scoreSeasonality: number;
      scoreBarrier: number;
      scoreOverall: number;
      rationale: string;
    }> = [];
    for (const [key, items] of buckets.entries()) {
      if (items.length < 2) continue;
      const avgReviews = items.reduce((s, x) => s + (x.reviewCount ?? 0), 0) / items.length;
      const totalRev = items.reduce((s, x) => s + (x.estimatedRevenueCents ?? 0), 0);
      const scoreDemand = clamp01(Math.log10(1 + totalRev / 100_000) / 6);
      const scoreCompetition = clamp01(1 - avgReviews / 5000);
      const scoreSeasonality = 0.6; // placeholder
      const scoreBarrier = 0.55;
      const scoreOverall = clamp01(
        scoreDemand * 0.4 + scoreCompetition * 0.3 + scoreBarrier * 0.2 + scoreSeasonality * 0.1,
      );
      out.push({
        label: key,
        asins: items.map((i) => i.asin),
        scoreDemand,
        scoreCompetition,
        scoreSeasonality,
        scoreBarrier,
        scoreOverall,
        rationale: `Heuristic cluster (n=${items.length}, avgReviews=${Math.round(avgReviews)})`,
      });
    }
    if (out.length === 0 && snapshots.length > 0) {
      // 单一 bucket fallback
      out.push({
        label: 'general',
        asins: snapshots.map((s) => s.asin),
        scoreDemand: 0.4,
        scoreCompetition: 0.5,
        scoreSeasonality: 0.5,
        scoreBarrier: 0.5,
        scoreOverall: 0.45,
        rationale: 'Single fallback cluster',
      });
    }
    return out.slice(0, 5);
  }

  // ──────────────────────────────────────────────────────────
  //  Watchlist (niche-level)
  // ──────────────────────────────────────────────────────────
  async addToWatchlist(
    tenantId: string,
    dto: { nicheId: string; note?: string },
  ) {
    const niche = await this.prisma.opportunityNiche.findFirst({
      where: { id: dto.nicheId, tenantId },
    });
    if (!niche) throw new NotFoundException('niche not found');

    const existing = await this.prisma.opportunityWatchlistItem.findUnique({
      where: { tenantId_nicheId: { tenantId, nicheId: dto.nicheId } },
    });
    if (existing) return { item: existing, created: false };

    const item = await this.prisma.opportunityWatchlistItem.create({
      data: {
        tenantId,
        nicheId: dto.nicheId,
        note: dto.note ?? null,
      },
    });
    return { item, created: true };
  }

  async removeFromWatchlist(tenantId: string, nicheId: string) {
    const existing = await this.prisma.opportunityWatchlistItem.findUnique({
      where: { tenantId_nicheId: { tenantId, nicheId } },
    });
    if (!existing || existing.tenantId !== tenantId) {
      throw new NotFoundException('watchlist item not found');
    }
    await this.prisma.opportunityWatchlistItem.delete({
      where: { id: existing.id },
    });
    return { ok: true };
  }

  async listWatchlist(tenantId: string) {
    const items = await this.prisma.opportunityWatchlistItem.findMany({
      where: { tenantId },
      orderBy: { addedAt: 'desc' },
      include: { niche: true },
    });
    if (items.length === 0) return { items: [] };

    const nicheIds = items.map((i) => i.nicheId);
    const latestSnapshots = await this.prisma.nicheScoreSnapshot.findMany({
      where: { tenantId, nicheId: { in: nicheIds } },
      orderBy: { snappedAt: 'desc' },
    });
    const latestByNiche = new Map<string, (typeof latestSnapshots)[number]>();
    for (const s of latestSnapshots) {
      if (!latestByNiche.has(s.nicheId)) latestByNiche.set(s.nicheId, s);
    }

    return {
      items: items.map((i) => ({
        ...i,
        latestSnapshot: latestByNiche.get(i.nicheId) ?? null,
      })),
    };
  }

  // ──────────────────────────────────────────────────────────
  //  Score snapshots
  // ──────────────────────────────────────────────────────────
  async snapshotNiche(tenantId: string, nicheId: string) {
    const niche = await this.prisma.opportunityNiche.findFirst({
      where: { id: nicheId, tenantId },
    });
    if (!niche) throw new NotFoundException('niche not found');

    const asins = ((niche.asinIds as string[]) ?? []);
    const snapshots = asins.length
      ? await this.prisma.asinSnapshot.findMany({
          where: { tenantId, asin: { in: asins } },
          orderBy: { takenAt: 'desc' },
          take: 60,
        })
      : [];

    // Derive a margin proxy from price spread + a trend proxy from review delta
    const prices = snapshots.map((s) => s.priceCents ?? 0).filter((n) => n > 0);
    const avgPrice = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : 0;
    const marginProxy = clamp01(avgPrice / 8000); // $80 cap → 1.0

    const prevSnap = await this.prisma.nicheScoreSnapshot.findFirst({
      where: { tenantId, nicheId },
      orderBy: { snappedAt: 'desc' },
    });
    const trendProxy = prevSnap
      ? clamp01(0.5 + (niche.scoreOverall - prevSnap.total) * 2)
      : 0.5;

    const demand = clamp01(niche.scoreDemand);
    const competition = clamp01(niche.scoreCompetition);
    const margin = clamp01(marginProxy);
    const trend = clamp01(trendProxy);
    const seasonality = clamp01(niche.scoreSeasonality);
    const total = clamp01(
      demand * 0.3 +
        competition * 0.25 +
        margin * 0.2 +
        trend * 0.15 +
        seasonality * 0.1,
    );

    return this.prisma.nicheScoreSnapshot.create({
      data: {
        tenantId,
        nicheId,
        demand,
        competition,
        margin,
        trend,
        seasonality,
        total,
      },
    });
  }

  async getNicheSnapshots(tenantId: string, nicheId: string, days = 30) {
    const niche = await this.prisma.opportunityNiche.findFirst({
      where: { id: nicheId, tenantId },
      select: { id: true },
    });
    if (!niche) throw new NotFoundException('niche not found');

    const since = new Date(Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000);
    const items = await this.prisma.nicheScoreSnapshot.findMany({
      where: { tenantId, nicheId, snappedAt: { gte: since } },
      orderBy: { snappedAt: 'asc' },
    });
    return { items, days };
  }

  // ──────────────────────────────────────────────────────────
  //  Niche detail (full)
  // ──────────────────────────────────────────────────────────
  async getNicheDetail(tenantId: string, nicheId: string) {
    const niche = await this.prisma.opportunityNiche.findFirst({
      where: { id: nicheId, tenantId },
      include: { scan: true },
    });
    if (!niche) throw new NotFoundException('niche not found');

    const [latestSnapshot, latestBrief, watch] = await Promise.all([
      this.prisma.nicheScoreSnapshot.findFirst({
        where: { tenantId, nicheId },
        orderBy: { snappedAt: 'desc' },
      }),
      this.prisma.opportunityBrief.findFirst({
        where: { tenantId, nicheId },
        orderBy: { generatedAt: 'desc' },
      }),
      this.prisma.opportunityWatchlistItem.findUnique({
        where: { tenantId_nicheId: { tenantId, nicheId } },
      }),
    ]);

    const asins = ((niche.asinIds as string[]) ?? []);
    const snapshots = asins.length
      ? await this.prisma.asinSnapshot.findMany({
          where: { tenantId, asin: { in: asins } },
          orderBy: { estimatedRevenueCents: 'desc' },
          take: 30,
        })
      : [];

    // Defensive normalization to canonical 0..1 — see top-of-file note.
    return {
      niche: normalizeNiche(niche),
      latestSnapshot,
      latestBrief,
      watched: !!watch,
      watchlistItem: watch,
      competitors: snapshots,
    };
  }

  // ──────────────────────────────────────────────────────────
  //  Compare
  // ──────────────────────────────────────────────────────────
  async compareNiches(tenantId: string, nicheIds: string[]) {
    if (!nicheIds || nicheIds.length < 2) {
      throw new BadRequestException('至少选择 2 个 niche 才能对比');
    }
    if (nicheIds.length > 6) {
      throw new BadRequestException('一次最多对比 6 个 niche');
    }
    const niches = await this.prisma.opportunityNiche.findMany({
      where: { tenantId, id: { in: nicheIds } },
    });
    if (niches.length !== nicheIds.length) {
      throw new NotFoundException('部分 niche 不属于当前租户或不存在');
    }

    const latestSnapshots = await this.prisma.nicheScoreSnapshot.findMany({
      where: { tenantId, nicheId: { in: nicheIds } },
      orderBy: { snappedAt: 'desc' },
    });
    const latestByNiche = new Map<string, (typeof latestSnapshots)[number]>();
    for (const s of latestSnapshots) {
      if (!latestByNiche.has(s.nicheId)) latestByNiche.set(s.nicheId, s);
    }

    const axes = [
      'demand',
      'competition',
      'margin',
      'trend',
      'seasonality',
      'total',
    ] as const;

    const matrix = niches.map((n) => {
      const snap = latestByNiche.get(n.id);
      // Defensive normalization to canonical 0..1 — see top-of-file note.
      // nicheScoreSnapshot rows are already 0..1 in the canonical path; the
      // niche columns may still carry legacy 0..100 values.
      const nn = normalizeNiche(n);
      return {
        nicheId: n.id,
        label: n.label,
        scoreOverall: nn.scoreOverall,
        rationale: n.rationale,
        scores: {
          demand: snap?.demand ?? nn.scoreDemand,
          competition: snap?.competition ?? nn.scoreCompetition,
          margin: snap?.margin ?? null,
          trend: snap?.trend ?? null,
          seasonality: snap?.seasonality ?? nn.scoreSeasonality,
          total: snap?.total ?? nn.scoreOverall,
        },
      };
    });

    const session = await this.prisma.nicheCompareSession.create({
      data: { tenantId, nicheIds: nicheIds as any },
    });

    return { sessionId: session.id, axes, matrix };
  }

  // ──────────────────────────────────────────────────────────
  //  Export
  // ──────────────────────────────────────────────────────────
  async exportScan(
    tenantId: string,
    scanId: string,
    format: 'csv' | 'json' = 'json',
  ) {
    const scan = await this.prisma.opportunityScan.findFirst({
      where: { id: scanId, tenantId },
    });
    if (!scan) throw new NotFoundException('scan not found');

    const [niches, snapshots] = await Promise.all([
      this.prisma.opportunityNiche.findMany({
        where: { tenantId, scanId },
        orderBy: { scoreOverall: 'desc' },
      }),
      this.prisma.asinSnapshot.findMany({
        where: { tenantId, scanId },
        orderBy: { estimatedRevenueCents: 'desc' },
      }),
    ]);

    if (format === 'json') {
      return {
        format: 'json',
        filename: `opportunity-scan-${scanId}.json`,
        contentType: 'application/json',
        body: { scan, niches, snapshots },
      };
    }

    // CSV: flat niches table + flat snapshots table joined as two sections
    const esc = (v: any) => {
      if (v == null) return '';
      const s = String(v).replace(/"/g, '""');
      return /[,\n"]/.test(s) ? `"${s}"` : s;
    };
    const nicheHeader =
      'niche_id,label,score_overall,score_demand,score_competition,score_seasonality,score_barrier,asin_count,rationale';
    const nicheRows = niches.map((n) =>
      [
        n.id,
        n.label,
        n.scoreOverall,
        n.scoreDemand,
        n.scoreCompetition,
        n.scoreSeasonality,
        n.scoreBarrier,
        ((n.asinIds as string[]) ?? []).length,
        n.rationale,
      ]
        .map(esc)
        .join(','),
    );
    const snapHeader =
      'asin,title,bsr,price_cents,review_count,rating,estimated_revenue_cents,taken_at';
    const snapRows = snapshots.map((s) =>
      [
        s.asin,
        s.title,
        s.bsr,
        s.priceCents,
        s.reviewCount,
        s.rating,
        s.estimatedRevenueCents,
        s.takenAt.toISOString(),
      ]
        .map(esc)
        .join(','),
    );
    const body =
      `# scan ${scan.id} — niches\n` +
      [nicheHeader, ...nicheRows].join('\n') +
      `\n\n# scan ${scan.id} — asin snapshots\n` +
      [snapHeader, ...snapRows].join('\n');

    return {
      format: 'csv',
      filename: `opportunity-scan-${scanId}.csv`,
      contentType: 'text/csv',
      body,
    };
  }
}

function clamp01(n: number): number {
  if (typeof n !== 'number' || Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Defensive score normalization — DB canonical is 0..1, but legacy seed rows
 * were written as 0..100 ints. A score >1.5 is a strong signal of the legacy
 * scale, so divide by 100 to bring it back into [0,1]. NaN/null → 0.
 */
function normalizeScore(n: number | null | undefined): number {
  if (n == null || typeof n !== 'number' || Number.isNaN(n)) return 0;
  const v = n > 1.5 ? n / 100 : n;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

function normalizeNiche<T extends {
  scoreOverall: number;
  scoreDemand: number;
  scoreCompetition: number;
  scoreSeasonality: number;
  scoreBarrier: number;
}>(n: T): T {
  return {
    ...n,
    scoreOverall: normalizeScore(n.scoreOverall),
    scoreDemand: normalizeScore(n.scoreDemand),
    scoreCompetition: normalizeScore(n.scoreCompetition),
    scoreSeasonality: normalizeScore(n.scoreSeasonality),
    scoreBarrier: normalizeScore(n.scoreBarrier),
  };
}
