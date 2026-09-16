import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { TraceRecorderService } from '../../agent-observability/trace-recorder.service';
import { WebSearchService } from '../../web-search/web-search.service';
import { OpportunityFiltersDto } from '../dto/opportunity-finder.dto';
import {
  OpportunityPipelineBusProvider,
  PipelineEvent,
} from './pipeline-events';
import {
  confidenceFromSample,
  forecastDemand,
  harvestAsinsFromSeed,
  isSyntheticHarvest,
  scoreOverall,
  seedClusters,
  SixAxisScores,
  SyntheticAsin,
  SYNTHETIC_DATA_NOTE,
  SYNTHETIC_DATA_NOTE_EN,
  SYNTHETIC_TAG,
} from './scoring';

export interface RunPipelineInput {
  scanId: string;
  tenantId: string;
  userId: string;
  seedQuery?: string | null;
  category?: string | null;
  marketplace: string;
  filters?: OpportunityFiltersDto;
}

export interface RunPipelineResult {
  nicheCount: number;
  asinCount: number;
  durationMs: number;
  /** True if at least one stage fell back to a heuristic because the LLM was unavailable. */
  degraded: boolean;
}

/** Internal per-stage type that flows through the pipeline. */
interface ClusterDraft {
  /** Stable temporary id used to thread the same cluster through scoring + brief. */
  draftId: string;
  label: string;
  members: SyntheticAsin[];
}

interface ScoredCluster extends ClusterDraft {
  scores: SixAxisScores;
  scoreOverall: number;
  /** Per-axis natural-language rationale produced by the scoring LLM. */
  axisRationales: Partial<Record<keyof SixAxisScores, string>>;
  /** Overall rationale (one-liner). */
  rationale: string;
  /**
   * One real-web grounding block fetched per niche in Stage 4 and reused by the
   * brief (Stage 5) + reflexion (Stage 7) stages to avoid re-querying. Null when
   * no web-search provider is configured — downstream stays honestly synthetic.
   */
  grounding?: string | null;
}

interface BriefDraft {
  paragraphs: string[]; // 2-3 paragraphs of running prose
  buyerPersona: string;
  differentiators: string[];
  suggestedSkus: string[];
  risks: string[];
}

interface ForecastedCluster extends ScoredCluster {
  confidence: number;
  forecast: ReturnType<typeof forecastDemand>;
  brief?: BriefDraft;
}

interface ReflectedCluster extends ForecastedCluster {
  reflectionCaveats: string[];
  /** Long-form critique persisted to OpportunityNiche.reasoning. */
  reflectionNarrative: string;
}

const TIER_MODEL_NAMES = {
  haiku: 'claude-haiku-4-5',
  sonnet: 'claude-sonnet-4-6',
  opus: 'claude-opus-4-7',
} as const;

/**
 * OpportunityPipelineService — 7-stage agentic pipeline for opportunity-finder.
 *
 * Architecture:
 *   1. Market research          (Haiku)        — canonicalise seed + suggest segments
 *   2. ASIN gathering           (deterministic mock; TODO real Helium10/JungleScout)
 *   3. Niche clustering         (Haiku)        — group ASINs into 3-5 niches
 *   4. Multi-axis scoring       (Sonnet)       — 6 axes × per-axis rationale
 *   5. Brief generation         (Sonnet)       — 2-3 paragraph product brief / niche
 *   6. Forecast & confidence    (pure code)    — 7d/30d/90d projections + confidence
 *   7. Reflexion critique       (Sonnet)       — buyer-pays / gap-real critique
 *
 * Each stage:
 *   - emits an SSE event via OpportunityPipelineBusProvider
 *   - calls onEvent (if provided) — so the caller can fan-out without subscribing
 *   - opens/closes an AgentRunTrace span via TraceRecorderService (cost + duration)
 *   - degrades gracefully if the LLM fails (falls back to deterministic heuristics)
 *
 * Persistence:
 *   - Stage 3 → creates OpportunityNiche rows (one per cluster).
 *   - Stage 4 → fills scoreBreakdown / scoreOverall / scoreDemand /
 *               scoreCompetition / scoreSeasonality / scoreBarrier on each row.
 *   - Stage 5 → creates OpportunityBrief rows.
 *   - Stage 6 → updates confidence + extends scoreBreakdown.forecast.
 *   - Stage 7 → updates reasoning + appends caveats to scoreBreakdown.
 *
 * All Prisma writes carry tenantId — verified at row-insert time, NEVER trusted
 * from the controller without a tenant-scoped findFirst beforehand.
 */
@Injectable()
export class OpportunityPipelineService {
  private readonly logger = new Logger(OpportunityPipelineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
    private readonly trace: TraceRecorderService,
    private readonly bus: OpportunityPipelineBusProvider,
    @Optional() private readonly webSearch?: WebSearchService,
  ) {}

  // ─────────────────────────────────────────────────────────────
  //  Entry point
  // ─────────────────────────────────────────────────────────────

  async runPipeline(
    args: RunPipelineInput,
    onEvent?: (event: PipelineEvent) => void,
  ): Promise<RunPipelineResult> {
    const { scanId, tenantId } = args;
    const t0 = Date.now();
    let seq = 0;
    let degraded = false;
    // Whether this run's ASIN candidates are synthesized (no real provider wired).
    // Threaded into prompts, persisted niche text, the harvest SSE event, and the
    // forecast so nothing downstream reads as real market data.
    const synthetic = isSyntheticHarvest();
    // Tracks whether at least one niche's axis scores / brief were grounded in a
    // live web-search block. When true AND the harvest is still synthetic, we emit
    // a THIRD provenance state ('mixed'): the qualitative judgments are real-web
    // grounded but the candidate ASIN snapshots remain synthesized.
    let grounded = false;
    // Provenance is finalised AFTER the stages run (so `grounded` is known); these
    // helpers read the live `grounded`/`synthetic` flags at call time.
    const buildProvenance = () => {
      if (!synthetic) {
        return { source: 'real' as const, confidence: 0.8, note: 'ASIN candidates harvested from a real provider.' };
      }
      if (grounded) {
        return {
          source: 'mixed' as const,
          confidence: 0.5,
          note:
            'axis scores & brief grounded in live web search; candidate ASIN snapshots still synthetic — bind SP-API/Keepa for real catalog',
        };
      }
      return { source: 'synthetic' as const, confidence: 0, note: SYNTHETIC_DATA_NOTE };
    };
    // isSyntheticHarvest() honesty tags stay on rationales regardless of grounding:
    // grounding the qualitative judgments does NOT make the synthetic ASIN numbers real.
    const tagRationale = (s: string): string =>
      synthetic && !s.startsWith(SYNTHETIC_TAG) ? `${SYNTHETIC_TAG} ${s}` : s;

    // Open a top-level AgentRunTrace (best-effort; openRun is fail-safe)
    const runTraceId = await this.trace.openRun({
      tenantId,
      // Reuse scanId as conversationId — gives observability a stable per-scan join key.
      conversationId: scanId,
      model: TIER_MODEL_NAMES.sonnet,
    });

    const emit = (event: PipelineEvent): void => {
      try {
        onEvent?.(event);
      } catch (e: any) {
        // Don't let a buggy listener stall the pipeline
        this.logger.warn(`onEvent callback threw: ${e?.message ?? e}`);
      }
      this.bus.emit(scanId, event);
    };

    const baseEnvelope = <S extends PipelineEvent['stage']>(stage: S) => ({
      scanId,
      tenantId,
      ts: new Date().toISOString(),
      stage,
      seq: ++seq,
    });

    // Reset state from any prior re-run — keep this fast & inside a single txn.
    await this.resetScanArtifacts(tenantId, scanId);

    emit({
      event: 'opportunity.scan.queued',
      ...baseEnvelope('queued'),
      payload: {
        seedQuery: args.seedQuery,
        category: args.category,
        marketplace: args.marketplace,
      },
    });

    let failedStage: PipelineEvent['stage'] = 'queued';
    try {
      // ── Stage 1 — Market research ────────────────────────────
      failedStage = 'research';
      const stage1Start = Date.now();
      emit({
        event: 'opportunity.research.started',
        ...baseEnvelope('research'),
        payload: {
          seedQuery: args.seedQuery,
          marketplace: args.marketplace,
        },
      });
      const research = await this.stageResearch(args, runTraceId);
      degraded = degraded || research.degraded;
      emit({
        event: 'opportunity.research.completed',
        ...baseEnvelope('research'),
        payload: {
          canonicalQuery: research.canonicalQuery,
          categories: research.categories,
          segments: research.segments,
          relatedQueries: research.relatedQueries,
          durationMs: Date.now() - stage1Start,
          usedModel: research.usedModel,
        },
      });

      // ── Stage 2 — ASIN gathering (deterministic mock) ────────
      failedStage = 'harvest';
      const stage2Start = Date.now();
      emit({
        event: 'opportunity.harvest.started',
        ...baseEnvelope('harvest'),
        payload: { seedQuery: research.canonicalQuery },
      });
      const asins = await this.stageHarvest(args, research.canonicalQuery);
      await this.persistAsinSnapshots(tenantId, scanId, asins);
      emit({
        event: 'opportunity.harvest.completed',
        ...baseEnvelope('harvest'),
        payload: {
          asinCount: asins.length,
          durationMs: Date.now() - stage2Start,
          // Provenance so the live UI can flag synthesized candidates instead of
          // presenting them as a real catalog harvest. The HARVEST itself is
          // binary synthetic/real — grounding (which only upgrades the qualitative
          // judgments to 'mixed') hasn't happened yet at this stage.
          source: synthetic ? 'synthetic' : 'real',
          provenanceNote: synthetic ? SYNTHETIC_DATA_NOTE : 'ASIN candidates harvested from a real provider.',
        } as any,
      });

      // ── Stage 3 — Niche clustering ───────────────────────────
      failedStage = 'cluster';
      const stage3Start = Date.now();
      emit({
        event: 'opportunity.cluster.started',
        ...baseEnvelope('cluster'),
        payload: { asinCount: asins.length },
      });
      const clusters = await this.stageCluster(args, research.canonicalQuery, asins, runTraceId);
      degraded = degraded || clusters.degraded;
      emit({
        event: 'opportunity.cluster.completed',
        ...baseEnvelope('cluster'),
        payload: {
          nicheCount: clusters.clusters.length,
          labels: clusters.clusters.map((c) => c.label),
          durationMs: Date.now() - stage3Start,
          usedModel: clusters.usedModel,
        },
      });

      // Persist niche shells with placeholder scores; we'll update after Stage 4.
      const persisted = await this.persistNicheShells(tenantId, scanId, clusters.clusters);

      // ── Stage 4 — Multi-axis scoring ─────────────────────────
      failedStage = 'scoring';
      const stage4Start = Date.now();
      emit({
        event: 'opportunity.scoring.started',
        ...baseEnvelope('scoring'),
        payload: { nicheCount: persisted.length },
      });
      // 并行打分(有界并发)——各 niche 互不依赖；串行会把 5-9 个 LLM+grounding 调用叠成上百秒。
      // mapPool 保序返回，且对每个 niche 的 DB 写/emit 都作用在各自行上，事件循环单线程下安全。
      const scored: ScoredCluster[] = await mapPool(persisted, NICHE_CONCURRENCY, async (row, i) => {
        const scoredCluster = await this.stageScoreOneNiche(
          args,
          research.canonicalQuery,
          row,
          runTraceId,
        );
        if (scoredCluster.grounding) grounded = true;
        // Persist axis-level scores immediately so the UI sees them stream in.
        // Cast to any because scoreBreakdown was added in migration
        // 20260530100000_add_niche_audit_fields (Prisma client picks it up post-generate).
        await this.prisma.opportunityNiche.update({
          where: { id: row.nicheId },
          data: {
            scoreOverall: scoredCluster.scoreOverall,
            scoreDemand: scoredCluster.scores.demand,
            scoreCompetition: scoredCluster.scores.competition,
            scoreSeasonality: scoredCluster.scores.seasonality,
            scoreBarrier: scoredCluster.scores.barrier,
            rationale: tagRationale(scoredCluster.rationale).slice(0, 1000),
            scoreBreakdown: {
              axes: scoredCluster.scores,
              axisRationales: scoredCluster.axisRationales,
              provenance: buildProvenance(),
            },
          } as any,
        });
        emit({
          event: 'opportunity.scoring.progress',
          ...baseEnvelope('scoring'),
          payload: {
            nicheId: row.nicheId,
            label: scoredCluster.label,
            scoreOverall: scoredCluster.scoreOverall,
            index: i,
            total: persisted.length,
          },
        });
        return scoredCluster;
      });
      emit({
        event: 'opportunity.scoring.completed',
        ...baseEnvelope('scoring'),
        payload: {
          nicheCount: scored.length,
          durationMs: Date.now() - stage4Start,
          usedModel: TIER_MODEL_NAMES.sonnet,
        },
      });

      // ── Stage 5 — Brief generation ───────────────────────────
      failedStage = 'brief';
      const stage5Start = Date.now();
      emit({
        event: 'opportunity.brief.started',
        ...baseEnvelope('brief'),
        payload: { nicheCount: scored.length },
      });
      let briefsCreated = 0;
      // Stage 6 produces the real confidence; estimate it here from sample size
      // alone so we can skip persisting briefs for very-low-confidence clusters
      // (per spec: confidence ≥ 0.45). Stage 6 will replace it.
      // 并行生成 brief(有界并发,保序)——这是最贵的一档(每条 ~11s),串行最伤延迟。
      const withBriefs: ForecastedCluster[] = await mapPool(scored, NICHE_CONCURRENCY, async (scoredCluster, i) => {
        const row = persisted[i];
        const provisionalConfidence = confidenceFromSample(
          scoredCluster.members.length,
          scoredCluster.scores,
        );
        const llmBrief = await this.stageBriefOneNiche(args, scoredCluster, runTraceId);
        // Fall back to a heuristic brief if the LLM is unavailable so we
        // always have *something* persisted — matches legacy generateBrief() behavior.
        const brief: BriefDraft = llmBrief ?? this.heuristicBrief(scoredCluster);

        if (provisionalConfidence >= 0.45) {
          // Idempotency: avoid duplicate briefs if the pipeline re-runs for the
          // same niche within this scan (crash-recovery resume).
          const existing = await this.prisma.opportunityBrief.findFirst({
            where: { tenantId, nicheId: row.nicheId },
            select: { id: true },
          });
          if (!existing) {
            await this.prisma.opportunityBrief.create({
              data: {
                tenantId,
                nicheId: row.nicheId,
                avatar: { lifestyle: brief.buyerPersona, painPoints: brief.risks } as any,
                painPoints: brief.risks as any,
                competitorWeaknesses: brief.differentiators as any,
                recommendedUSPs: brief.suggestedSkus as any,
              },
            });
            briefsCreated++;
          }
        }
        emit({
          event: 'opportunity.brief.progress',
          ...baseEnvelope('brief'),
          payload: {
            nicheId: row.nicheId,
            label: scoredCluster.label,
            index: i,
            total: scored.length,
          },
        });
        return {
          ...scoredCluster,
          brief,
          // Filled in Stage 6
          confidence: 0,
          forecast: forecastDemand(scoredCluster.scores, scoredCluster.members.length),
        };
      });
      emit({
        event: 'opportunity.brief.completed',
        ...baseEnvelope('brief'),
        payload: {
          briefsCreated,
          durationMs: Date.now() - stage5Start,
          usedModel: TIER_MODEL_NAMES.sonnet,
        },
      });

      // ── Stage 6 — Forecast & confidence (pure code) ──────────
      failedStage = 'forecast';
      const stage6Start = Date.now();
      const forecasted: ForecastedCluster[] = withBriefs.map((c) => {
        const confidence = confidenceFromSample(c.members.length, c.scores);
        const forecast = forecastDemand(c.scores, c.members.length);
        return { ...c, confidence, forecast };
      });
      // Persist Stage 6 numbers (confidence + forecast inside scoreBreakdown)
      // — same `as any` rationale as Stage 4.
      await Promise.all(
        forecasted.map((c, i) =>
          this.prisma.opportunityNiche.update({
            where: { id: persisted[i].nicheId },
            data: {
              confidence: c.confidence,
              scoreBreakdown: {
                axes: c.scores,
                axisRationales: c.axisRationales,
                // Forecast is illustrative when inputs are synthetic — flag it so the
                // UI doesn't render the $ projection as a real revenue estimate.
                forecast: { ...c.forecast, illustrative: synthetic },
                provenance: buildProvenance(),
              },
            } as any,
          }),
        ),
      );
      emit({
        event: 'opportunity.forecast.completed',
        ...baseEnvelope('forecast'),
        payload: { nicheCount: forecasted.length, durationMs: Date.now() - stage6Start },
      });

      // ── Stage 7 — Reflexion critique ─────────────────────────
      failedStage = 'reflection';
      const stage7Start = Date.now();
      emit({
        event: 'opportunity.reflection.started',
        ...baseEnvelope('reflection'),
        payload: { nicheCount: forecasted.length },
      });
      let lowConfidenceCount = 0;
      // 并行 reflexion(有界并发,保序)。
      const reflected: ReflectedCluster[] = await mapPool(forecasted, NICHE_CONCURRENCY, async (cluster, i) => {
        const refl = await this.stageReflectOneNiche(args, cluster, runTraceId);
        const adjustedConfidence = refl.flagged
          ? Math.min(cluster.confidence, 0.4)
          : cluster.confidence;
        if (adjustedConfidence < 0.45) lowConfidenceCount++;

        const baseRationale = refl.flagged
          ? `${cluster.rationale}（⚠️ ${refl.caveats.slice(0, 2).join('；')}）`
          : cluster.rationale;
        const finalRationale = tagRationale(baseRationale);
        // Lead the long-form reasoning with the synthetic caveat so it's the first
        // thing a reader sees, not buried after the LLM critique.
        const finalReasoning = synthetic
          ? `${SYNTHETIC_DATA_NOTE}\n\n${refl.narrative}`
          : refl.narrative;

        await this.prisma.opportunityNiche.update({
          where: { id: persisted[i].nicheId },
          data: {
            confidence: adjustedConfidence,
            rationale: finalRationale.slice(0, 1000),
            reasoning: finalReasoning.slice(0, 4000),
            scoreBreakdown: {
              axes: cluster.scores,
              axisRationales: cluster.axisRationales,
              forecast: { ...cluster.forecast, illustrative: synthetic },
              provenance: buildProvenance(),
              reflection: {
                flagged: refl.flagged,
                caveats: refl.caveats,
                narrative: refl.narrative,
              },
            },
          } as any,
        });

        return {
          ...cluster,
          confidence: adjustedConfidence,
          reflectionCaveats: refl.caveats,
          reflectionNarrative: refl.narrative,
        };
      });
      emit({
        event: 'opportunity.reflection.completed',
        ...baseEnvelope('reflection'),
        payload: {
          lowConfidenceCount,
          durationMs: Date.now() - stage7Start,
          usedModel: TIER_MODEL_NAMES.sonnet,
        },
      });

      const durationMs = Date.now() - t0;
      emit({
        event: 'opportunity.scan.done',
        ...baseEnvelope('done'),
        payload: {
          nicheCount: reflected.length,
          asinCount: asins.length,
          durationMs,
        },
      });

      await this.trace.closeRun({ runTraceId: runTraceId ?? '', status: 'done' });
      return { nicheCount: reflected.length, asinCount: asins.length, durationMs, degraded };
    } catch (err: any) {
      const message = err?.message ?? String(err);
      this.logger.error(`pipeline ${scanId} failed at stage=${failedStage}: ${message}`);
      emit({
        event: 'opportunity.scan.failed',
        ...baseEnvelope('failed'),
        payload: {
          error: message.slice(0, 500),
          failedStage,
          durationMs: Date.now() - t0,
        },
      });
      await this.trace.closeRun({
        runTraceId: runTraceId ?? '',
        status: 'failed',
        errorReason: message.slice(0, 500),
      });
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  Stage 1 — Market research
  // ─────────────────────────────────────────────────────────────
  private async stageResearch(
    args: RunPipelineInput,
    runTraceId: string | null,
  ): Promise<{
    canonicalQuery: string;
    categories: string[];
    segments: string[];
    relatedQueries: string[];
    usedModel: string;
    degraded: boolean;
  }> {
    const seed = args.seedQuery ?? args.category ?? 'general';
    const spanId = await this.trace.recordToolStart({
      tenantId: args.tenantId,
      runTraceId: runTraceId ?? '',
      toolName: 'opportunity.research',
      input: { seed, marketplace: args.marketplace },
    });

    // Grounding — fetch real web context for the seed so categories / segments /
    // related queries reflect the actual market rather than the model's memory.
    const grounding = await this.fetchGrounding(`${seed} Amazon ${args.marketplace} market competitors categories`);

    const llm = await this.structured.complete<{
      canonicalQuery: string;
      categories: string[];
      segments: string[];
      relatedQueries: string[];
    }>({
      system:
        'You are an Amazon market research analyst. Given a seed query and marketplace, produce ' +
        'a brief that canonicalises the query (best 1-2 word product noun phrase), lists 3-5 ' +
        'plausible parent categories, 3-6 customer segments (lifestyle / use-case), and 4-8 ' +
        'related search queries a shopper might also type. Be specific and concrete — no ' +
        'generic marketing language.' +
        (grounding ? '\nReal web search results are provided below — ground your categories, segments and related queries in them.' : ''),
      user: JSON.stringify({
        seed,
        marketplace: args.marketplace,
        category: args.category,
        ...(grounding ? { real_web_context: grounding } : {}),
      }),
      model: 'haiku',
      reasonTag: 'opportunity_research',
      tenantId: args.tenantId,
      userId: args.userId,
      schema: {
        type: 'object',
        properties: {
          canonicalQuery: { type: 'string' },
          categories: { type: 'array', items: { type: 'string' } },
          segments: { type: 'array', items: { type: 'string' } },
          relatedQueries: { type: 'array', items: { type: 'string' } },
        },
        required: ['canonicalQuery', 'categories', 'segments', 'relatedQueries'],
      },
    });

    if (llm.ok) {
      await this.trace.recordToolEnd({ spanId: spanId ?? '', status: 'ok', output: llm.data });
      return {
        canonicalQuery: llm.data.canonicalQuery,
        categories: llm.data.categories,
        segments: llm.data.segments,
        relatedQueries: llm.data.relatedQueries,
        usedModel: TIER_MODEL_NAMES.haiku,
        degraded: false,
      };
    }

    await this.trace.recordToolEnd({
      spanId: spanId ?? '',
      status: 'error',
      errorMessage: llm.error,
    });
    // Heuristic fallback — still gives downstream stages something to work with.
    return {
      canonicalQuery: seed,
      categories: [args.category ?? 'general'],
      segments: ['budget-conscious', 'gift-shoppers', 'enthusiasts'],
      relatedQueries: [seed, `${seed} pro`, `${seed} for travel`, `cheap ${seed}`],
      usedModel: 'heuristic',
      degraded: true,
    };
  }

  /**
   * Real-web grounding block for prompt injection. Null when no web-search
   * provider is configured — callers fall back to ungrounded behavior (which
   * stays honestly synthetic-tagged), they must NOT fabricate instead.
   */
  private async fetchGrounding(query: string, count = 6): Promise<string | null> {
    if (!this.webSearch?.isConfigured()) return null;
    try {
      const block = await this.webSearch.groundingBlock(query, { count });
      return block ? block.text.slice(0, 4000) : null;
    } catch (e: any) {
      this.logger.warn(`opportunity grounding failed: ${e?.message ?? e}`);
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  Stage 2 — ASIN gathering (deterministic mock)
  //
  //  TODO(real-impl): replace harvestAsinsFromSeed with a Helium10 /
  //  JungleScout / SP-API integration. The interface that returns
  //  SyntheticAsin[] is intentionally provider-agnostic.
  // ─────────────────────────────────────────────────────────────
  private async stageHarvest(args: RunPipelineInput, canonicalQuery: string): Promise<SyntheticAsin[]> {
    return harvestAsinsFromSeed(canonicalQuery, args.marketplace, args.filters);
  }

  // ─────────────────────────────────────────────────────────────
  //  Stage 3 — Niche clustering
  // ─────────────────────────────────────────────────────────────
  private async stageCluster(
    args: RunPipelineInput,
    canonicalQuery: string,
    asins: SyntheticAsin[],
    runTraceId: string | null,
  ): Promise<{ clusters: ClusterDraft[]; usedModel: string; degraded: boolean }> {
    const spanId = await this.trace.recordToolStart({
      tenantId: args.tenantId,
      runTraceId: runTraceId ?? '',
      toolName: 'opportunity.cluster',
      input: { canonicalQuery, asinCount: asins.length },
    });

    const llm = await this.structured.complete<{
      clusters: Array<{ label: string; asins: string[] }>;
    }>({
      system:
        'You are an Amazon catalog analyst. Group the given ASINs into 3-5 niche clusters by ' +
        'semantic similarity (same use-case, same buyer intent). Give each cluster a short ' +
        'concrete label (<= 6 words). Every ASIN must appear in exactly one cluster.',
      user: JSON.stringify({
        canonicalQuery,
        asins: asins.map((a) => ({
          asin: a.asin,
          title: a.title,
          brand: a.brand,
          priceCents: a.priceCents,
        })),
      }).slice(0, 10000),
      model: 'haiku',
      reasonTag: 'opportunity_cluster',
      tenantId: args.tenantId,
      userId: args.userId,
      schema: {
        type: 'object',
        properties: {
          clusters: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                asins: { type: 'array', items: { type: 'string' } },
              },
              required: ['label', 'asins'],
            },
          },
        },
        required: ['clusters'],
      },
    });

    const byAsin = new Map(asins.map((a) => [a.asin, a]));
    if (llm.ok && llm.data.clusters.length > 0) {
      const out: ClusterDraft[] = llm.data.clusters
        .map((c, i) => ({
          draftId: `c${i}`,
          label: c.label.slice(0, 120),
          members: c.asins.map((id) => byAsin.get(id)).filter((m): m is SyntheticAsin => !!m),
        }))
        .filter((c) => c.members.length > 0);
      if (out.length > 0) {
        await this.trace.recordToolEnd({
          spanId: spanId ?? '',
          status: 'ok',
          output: { count: out.length },
        });
        return { clusters: out, usedModel: TIER_MODEL_NAMES.haiku, degraded: false };
      }
    }

    // Fallback: hash-based deterministic clusters
    await this.trace.recordToolEnd({
      spanId: spanId ?? '',
      status: 'error',
      errorMessage: llm.ok ? 'no clusters returned' : llm.error,
    });
    const seeded = seedClusters(asins);
    return {
      clusters: seeded.map((c, i) => ({ draftId: `c${i}`, label: c.label, members: c.members })),
      usedModel: 'heuristic',
      degraded: true,
    };
  }

  // ─────────────────────────────────────────────────────────────
  //  Stage 4 — One-niche six-axis scoring (Sonnet)
  // ─────────────────────────────────────────────────────────────
  private async stageScoreOneNiche(
    args: RunPipelineInput,
    canonicalQuery: string,
    row: { nicheId: string; cluster: ClusterDraft },
    runTraceId: string | null,
  ): Promise<ScoredCluster> {
    const spanId = await this.trace.recordToolStart({
      tenantId: args.tenantId,
      runTraceId: runTraceId ?? '',
      toolName: 'opportunity.score',
      input: { nicheId: row.nicheId, label: row.cluster.label },
    });

    // One shared real-web grounding block per niche — fetched here and threaded
    // through to the brief (Stage 5) + reflexion (Stage 7) stages via the returned
    // ScoredCluster so we only pay for ONE web search per niche, not three.
    // Lower count (4) keeps cost/latency down. Null when no provider is configured.
    const seed = args.seedQuery ?? args.category ?? canonicalQuery;
    const grounding = await this.fetchGrounding(
      `${seed} ${row.cluster.label} Amazon ${args.marketplace} demand competition trend seasonality 2026`,
      4,
    );

    // Trim the synthetic competitor list FIRST so the real grounding text isn't
    // chopped by the .slice() truncation of the user payload below.
    const competitorSummary = row.cluster.members.slice(0, grounding ? 10 : 20).map((m) => ({
      asin: m.asin,
      title: m.title,
      priceCents: m.priceCents,
      rating: m.rating,
      reviewCount: m.reviewCount,
      bsr: m.bsr,
      monthlyRevenueCents: m.estimatedRevenueCents,
    }));

    type AxisRationales = Record<keyof SixAxisScores, string>;
    const llm = await this.structured.complete<{
      scores: SixAxisScores;
      axisRationales: AxisRationales;
      overallRationale: string;
    }>({
      system:
        'You are a senior Amazon selection analyst. Score the niche on six axes (0..1):\n' +
        '  - demand        : how strong is buyer demand (revenue, BSR, search volume proxy)\n' +
        '  - competition   : how saturated (more reviews + more sellers = HIGHER score = harder)\n' +
        '  - margin        : profit potential after typical FBA + ad costs (higher AOV + lower\n' +
        '                    sourcing complexity = higher)\n' +
        '  - trend         : 12-month directional trend (rising = higher)\n' +
        '  - seasonality   : seasonality RISK (higher = more concentrated peak = MORE risk)\n' +
        '  - barrier       : entry barrier (cert, IP, capital = HIGHER = harder to enter)\n' +
        'For each axis, give a short (<=20 word) rationale. Then an overallRationale ' +
        '(<=80 chars). Be concrete; cite competitor data points where possible.' +
        (grounding
          ? '\nReal web search results are provided in real_web_context — base the demand, competition, trend and seasonality axes on the actual signals in them (search volume, seller count, seasonality, trend language). Do NOT invent ASIN / BSR / exact search-volume numbers not present in the results.'
          : '') +
        (isSyntheticHarvest() ? `\n${SYNTHETIC_DATA_NOTE_EN}` : ''),
      user: JSON.stringify({
        seed: canonicalQuery,
        marketplace: args.marketplace,
        label: row.cluster.label,
        competitors: competitorSummary,
        ...(grounding ? { real_web_context: grounding } : {}),
      }).slice(0, 10000),
      model: 'sonnet',
      reasonTag: 'opportunity_score',
      tenantId: args.tenantId,
      userId: args.userId,
      schema: {
        type: 'object',
        properties: {
          scores: {
            type: 'object',
            properties: {
              demand: { type: 'number' },
              competition: { type: 'number' },
              margin: { type: 'number' },
              trend: { type: 'number' },
              seasonality: { type: 'number' },
              barrier: { type: 'number' },
            },
            required: ['demand', 'competition', 'margin', 'trend', 'seasonality', 'barrier'],
          },
          axisRationales: {
            type: 'object',
            properties: {
              demand: { type: 'string' },
              competition: { type: 'string' },
              margin: { type: 'string' },
              trend: { type: 'string' },
              seasonality: { type: 'string' },
              barrier: { type: 'string' },
            },
            required: ['demand', 'competition', 'margin', 'trend', 'seasonality', 'barrier'],
          },
          overallRationale: { type: 'string' },
        },
        required: ['scores', 'axisRationales', 'overallRationale'],
      },
    });

    if (llm.ok) {
      const scores: SixAxisScores = {
        demand: clamp01Loose(llm.data.scores.demand),
        competition: clamp01Loose(llm.data.scores.competition),
        margin: clamp01Loose(llm.data.scores.margin),
        trend: clamp01Loose(llm.data.scores.trend),
        seasonality: clamp01Loose(llm.data.scores.seasonality),
        barrier: clamp01Loose(llm.data.scores.barrier),
      };
      const overall = scoreOverall(scores);
      await this.trace.recordToolEnd({
        spanId: spanId ?? '',
        status: 'ok',
        output: { scoreOverall: overall },
      });
      return {
        ...row.cluster,
        scores,
        scoreOverall: overall,
        axisRationales: llm.data.axisRationales as any,
        rationale: llm.data.overallRationale,
        grounding,
      };
    }

    await this.trace.recordToolEnd({
      spanId: spanId ?? '',
      status: 'error',
      errorMessage: llm.error,
    });
    // Heuristic fallback
    const avgReviews =
      row.cluster.members.reduce((s, m) => s + (m.reviewCount ?? 0), 0) /
      Math.max(1, row.cluster.members.length);
    const totalRev = row.cluster.members.reduce((s, m) => s + (m.estimatedRevenueCents ?? 0), 0);
    const avgPrice =
      row.cluster.members.reduce((s, m) => s + (m.priceCents ?? 0), 0) /
      Math.max(1, row.cluster.members.length);
    const heuristic: SixAxisScores = {
      demand: Math.min(1, Math.log10(1 + totalRev / 100_000) / 6),
      competition: Math.min(1, avgReviews / 5000),
      margin: Math.min(1, avgPrice / 8000),
      trend: 0.55,
      seasonality: 0.4,
      barrier: 0.4,
    };
    return {
      ...row.cluster,
      scores: heuristic,
      scoreOverall: scoreOverall(heuristic),
      axisRationales: {
        demand: `n=${row.cluster.members.length}, total revenue proxy ${Math.round(totalRev / 100)}`,
        competition: `avg reviews ${Math.round(avgReviews)}`,
        margin: `avg price $${(avgPrice / 100).toFixed(2)}`,
        trend: 'heuristic baseline',
        seasonality: 'heuristic baseline',
        barrier: 'heuristic baseline',
      },
      rationale: `Heuristic score (n=${row.cluster.members.length})`,
      grounding,
    };
  }

  // ─────────────────────────────────────────────────────────────
  //  Stage 5 — One-niche brief (Sonnet)
  // ─────────────────────────────────────────────────────────────
  private async stageBriefOneNiche(
    args: RunPipelineInput,
    cluster: ScoredCluster,
    runTraceId: string | null,
  ): Promise<BriefDraft | null> {
    const spanId = await this.trace.recordToolStart({
      tenantId: args.tenantId,
      runTraceId: runTraceId ?? '',
      toolName: 'opportunity.brief',
      input: { label: cluster.label },
    });

    const llm = await this.structured.complete<{
      paragraphs: string[];
      buyerPersona: string;
      differentiators: string[];
      suggestedSkus: string[];
      risks: string[];
    }>({
      system:
        'You are a product development advisor for a cross-border Amazon seller. Given a ' +
        'niche with scoring + competitor data, write a brief:\n' +
        '  - paragraphs    : 2-3 paragraphs of running prose (each 60-120 words)\n' +
        '  - buyerPersona  : 1-2 sentences describing the target buyer\n' +
        '  - differentiators : 3-5 bullets the seller could use to win vs competitors\n' +
        '  - suggestedSkus : 3-5 specific SKU variants (size / color / bundle)\n' +
        '  - risks         : 3 honest risks (margin, returns, ad cost, IP)\n' +
        'Be concrete. Reference competitor weaknesses. Do not pad.' +
        (cluster.grounding
          ? '\nReal web search results are provided in real_web_context — derive the differentiators and competitor weaknesses from the actual complaints / negative reviews / common problems mentioned in them. Do NOT invent real ASIN / numeric figures absent from the results.'
          : '') +
        (isSyntheticHarvest() ? `\n${SYNTHETIC_DATA_NOTE_EN}` : ''),
      user: JSON.stringify({
        label: cluster.label,
        scores: cluster.scores,
        scoreOverall: cluster.scoreOverall,
        // Trim the synthetic competitor list when grounded so the real web text
        // below isn't chopped by the .slice() truncation.
        competitors: cluster.members.slice(0, cluster.grounding ? 5 : 10).map((m) => ({
          title: m.title,
          rating: m.rating,
          reviewCount: m.reviewCount,
          priceCents: m.priceCents,
        })),
        ...(cluster.grounding ? { real_web_context: cluster.grounding } : {}),
      }).slice(0, 10000),
      model: 'sonnet',
      reasonTag: 'opportunity_brief',
      tenantId: args.tenantId,
      userId: args.userId,
      schema: {
        type: 'object',
        properties: {
          paragraphs: { type: 'array', items: { type: 'string' } },
          buyerPersona: { type: 'string' },
          differentiators: { type: 'array', items: { type: 'string' } },
          suggestedSkus: { type: 'array', items: { type: 'string' } },
          risks: { type: 'array', items: { type: 'string' } },
        },
        required: ['paragraphs', 'buyerPersona', 'differentiators', 'suggestedSkus', 'risks'],
      },
    });

    if (llm.ok) {
      await this.trace.recordToolEnd({
        spanId: spanId ?? '',
        status: 'ok',
        output: { paragraphCount: llm.data.paragraphs.length },
      });
      return llm.data;
    }

    await this.trace.recordToolEnd({
      spanId: spanId ?? '',
      status: 'error',
      errorMessage: llm.error,
    });
    return null;
  }

  /**
   * Heuristic brief fallback — produces a usable BriefDraft from the cluster's
   * scores + competitor stats when the LLM is unavailable. Mirrors the legacy
   * generateBrief() fallback in OpportunityFinderService.
   */
  private heuristicBrief(cluster: ScoredCluster): BriefDraft {
    const members = cluster.members;
    const avgPriceCents =
      members.reduce((s, m) => s + (m.priceCents ?? 0), 0) / Math.max(1, members.length);
    const avgRating =
      members.reduce((s, m) => s + (m.rating ?? 0), 0) / Math.max(1, members.length);
    const lowRated = members.filter((m) => (m.rating ?? 5) < 4.2).length;
    return {
      paragraphs: [
        `${cluster.label} 集群当前竞品均价 $${(avgPriceCents / 100).toFixed(2)}，` +
          `平均评分 ${avgRating.toFixed(1)}，样本 ${members.length} 个。` +
          `综合分 ${(cluster.scoreOverall * 100).toFixed(0)}/100。`,
      ],
      buyerPersona: '25-44 岁注重性价比与日常便利的中产消费者',
      differentiators: [
        '更耐用的材质 / 更长质保',
        '本地化说明书与包装',
        '差异化配色或捆绑套装',
      ],
      suggestedSkus: ['标准款', '升级款 (优质材质)', '套装款 (含配件)'],
      risks: [
        lowRated > 0 ? '低评分竞品多，需重点把控品控' : '现有头部评分高 → 进入门槛拉升',
        '广告竞价可能侵蚀毛利',
        '退货率受材质 / 尺寸描述影响',
      ],
    };
  }

  // ─────────────────────────────────────────────────────────────
  //  Stage 7 — Reflexion (would a buyer pay? is the gap real?)
  // ─────────────────────────────────────────────────────────────
  private async stageReflectOneNiche(
    args: RunPipelineInput,
    cluster: ForecastedCluster,
    runTraceId: string | null,
  ): Promise<{ flagged: boolean; caveats: string[]; narrative: string }> {
    const spanId = await this.trace.recordToolStart({
      tenantId: args.tenantId,
      runTraceId: runTraceId ?? '',
      toolName: 'opportunity.reflect',
      input: { label: cluster.label, scoreOverall: cluster.scoreOverall },
    });

    const llm = await this.structured.complete<{
      buyerWillPay: boolean;
      gapIsReal: boolean;
      caveats: string[];
      narrative: string;
    }>({
      system:
        'You are a skeptical product strategy reviewer. Given a niche with scores, brief, and ' +
        'competitor data, answer:\n' +
        '  - buyerWillPay : would a real buyer actually pay the proposed price for the value ' +
        '                   delivered? (true/false)\n' +
        '  - gapIsReal    : is the competitor weakness actually a gap, or are the listed ' +
        '                   weaknesses cosmetic? (true/false)\n' +
        '  - caveats      : 0-4 short caveats the seller should know before committing budget\n' +
        '  - narrative    : 80-200 word critique covering the reasoning behind the booleans\n' +
        'Lean conservative. If sample size is small (<8 ASINs) or scores are conflicting ' +
        '(e.g. demand>0.8 AND margin<0.2), flag it.' +
        (cluster.grounding
          ? '\nReal web search results are provided in real_web_context — judge market gap / saturation / buyer willingness-to-pay against the actual signals in them. Do NOT invent figures absent from the results.'
          : '') +
        (isSyntheticHarvest()
          ? `\n${SYNTHETIC_DATA_NOTE_EN} Treat the data quality itself as a caveat and say so.`
          : ''),
      user: JSON.stringify({
        label: cluster.label,
        scores: cluster.scores,
        scoreOverall: cluster.scoreOverall,
        confidence: cluster.confidence,
        forecast: cluster.forecast,
        memberCount: cluster.members.length,
        rationale: cluster.rationale,
        brief: cluster.brief
          ? {
              persona: cluster.brief.buyerPersona,
              differentiators: cluster.brief.differentiators,
              risks: cluster.brief.risks,
            }
          : null,
        ...(cluster.grounding ? { real_web_context: cluster.grounding } : {}),
      }).slice(0, 8000),
      model: 'sonnet',
      reasonTag: 'opportunity_reflect',
      tenantId: args.tenantId,
      userId: args.userId,
      schema: {
        type: 'object',
        properties: {
          buyerWillPay: { type: 'boolean' },
          gapIsReal: { type: 'boolean' },
          caveats: { type: 'array', items: { type: 'string' } },
          narrative: { type: 'string' },
        },
        required: ['buyerWillPay', 'gapIsReal', 'caveats', 'narrative'],
      },
    });

    if (llm.ok) {
      const flagged = !llm.data.buyerWillPay || !llm.data.gapIsReal;
      await this.trace.recordToolEnd({
        spanId: spanId ?? '',
        status: 'ok',
        output: { flagged },
      });
      return { flagged, caveats: llm.data.caveats, narrative: llm.data.narrative };
    }

    await this.trace.recordToolEnd({
      spanId: spanId ?? '',
      status: 'error',
      errorMessage: llm.error,
    });
    // Conservative fallback: don't flag, but record the absence in the narrative.
    return {
      flagged: false,
      caveats: [],
      narrative: 'Reflexion stage skipped (LLM unavailable); rely on heuristic confidence only.',
    };
  }

  // ─────────────────────────────────────────────────────────────
  //  Persistence helpers
  // ─────────────────────────────────────────────────────────────

  private async resetScanArtifacts(tenantId: string, scanId: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.asinSnapshot.deleteMany({ where: { scanId, tenantId } }),
      this.prisma.opportunityNiche.deleteMany({ where: { scanId, tenantId } }),
    ]);
  }

  private async persistAsinSnapshots(
    tenantId: string,
    scanId: string,
    asins: SyntheticAsin[],
  ): Promise<void> {
    if (asins.length === 0) return;
    const now = new Date();
    await this.prisma.asinSnapshot.createMany({
      data: asins.map((a) => ({
        tenantId,
        scanId,
        asin: a.asin,
        title: a.title,
        bsr: a.bsr,
        priceCents: a.priceCents,
        reviewCount: a.reviewCount,
        rating: a.rating,
        estimatedRevenueCents: a.estimatedRevenueCents,
        takenAt: now,
      })),
    });
  }

  /**
   * Create the OpportunityNiche shells with placeholder scores so the UI can render
   * the cluster list immediately. Stage 4 fills in real scores via update().
   */
  private async persistNicheShells(
    tenantId: string,
    scanId: string,
    clusters: ClusterDraft[],
  ): Promise<Array<{ nicheId: string; cluster: ClusterDraft }>> {
    const created = await this.prisma.$transaction(
      clusters.map((c) =>
        this.prisma.opportunityNiche.create({
          data: {
            tenantId,
            scanId,
            label: c.label.slice(0, 200),
            asinIds: c.members.map((m) => m.asin) as any,
            // Placeholders — Stage 4 overwrites these inside the same pipeline run.
            scoreOverall: 0,
            scoreDemand: 0,
            scoreCompetition: 0,
            scoreSeasonality: 0,
            scoreBarrier: 0,
            rationale: 'Pending scoring…',
          },
        }),
      ),
    );
    return created.map((row, i) => ({ nicheId: row.id, cluster: clusters[i] }));
  }
}

/** 每条 niche 的打分/简报/反思互不依赖，可并行；有界并发避免把 LLM 网关打爆。env OPP_NICHE_CONCURRENCY 可调。 */
const NICHE_CONCURRENCY = Math.max(1, Number(process.env.OPP_NICHE_CONCURRENCY) || 6);

/** 有界并发 map：滑动窗口跑 fn，按输入下标保序返回结果。 */
async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length || 1)) },
    async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        results[i] = await fn(items[i], i);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

function clamp01Loose(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}
