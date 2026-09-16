import { Injectable, Logger, Optional, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { AlertService } from '../alert/alert.service';

export type ModelTier = 'haiku' | 'sonnet' | 'opus';

// LLM_MODEL_OVERRIDE：把所有 tier 映射到同一个模型名（用于 Qwen / DeepSeek 等 Anthropic 兼容端点，
// 它们只认自己的模型名如 qwen-max / deepseek-chat，不认 claude-*）
const MODEL_OVERRIDE = process.env.LLM_MODEL_OVERRIDE?.trim();
const TIER_TO_MODEL: Record<ModelTier, string> = MODEL_OVERRIDE
  ? { haiku: MODEL_OVERRIDE, sonnet: MODEL_OVERRIDE, opus: MODEL_OVERRIDE }
  : {
      haiku: 'claude-haiku-4-5-20251001',
      sonnet: 'claude-sonnet-4-6',
      opus: 'claude-opus-4-7',
    };

const PRICE_PER_1K_USD: Record<ModelTier, { in: number; out: number }> = {
  haiku:  { in: 0.0008, out: 0.004 },
  sonnet: { in: 0.003,  out: 0.015 },
  opus:   { in: 0.015,  out: 0.075 },
};

// 把 model id 反推回 tier（用于 record() 接受任意 model）
function modelToTier(model: string): ModelTier {
  if (model.includes('haiku')) return 'haiku';
  if (model.includes('opus')) return 'opus';
  return 'sonnet';
}

export interface RoutingDecision {
  tier: ModelTier;
  model: string;
  reason: string;
  signals: Record<string, number | boolean | string>;
  /** 估算节省（vs 总用 opus） */
  estSavingsPct?: number;
}

/**
 * ModelRouter — 按 prompt 复杂度自动选择模型
 *
 * 信号:
 *   - length: 短查询 → Haiku；> 800 字符 → Sonnet/Opus
 *   - has_multi_step: 含"完整上架/一条龙/和...一起" → Opus
 *   - has_data_analysis: 含"分析/对比/为什么/怎么优化" → Sonnet
 *   - has_creative: 含"创意/写文案/起标题" → Sonnet
 *   - has_simple_lookup: 含"什么是/where is/list/查"且短 → Haiku
 *   - has_code: 含 ``` 或 SQL → Sonnet
 *
 * 节省:
 *   假设流量分布 50% 简单 / 35% 中等 / 15% 复杂
 *   全 Opus: 100% 成本基线
 *   智能路由: 50%×Haiku(~5%) + 35%×Sonnet(~20%) + 15%×Opus(100%) ≈ 24.5%
 *   省 75%
 */
@Injectable()
export class ModelRouterService {
  private readonly logger = new Logger(ModelRouterService.name);

  // 月度预算缓存：(tenantId → {soft, hard, monthSpentUsd, notifyEmail, expiresAt})
  // monthSpentUsd 缓存 60s，避免每次 LLM call 都 SUM 全表
  private budgetCache = new Map<
    string,
    { soft: number; hard: number | null; notifyEmail: string | null; monthSpentUsd: number; expiresAt: number }
  >();
  private readonly BUDGET_CACHE_MS = 60_000;

  // @Optional() —— 单测 / boot 顺序问题时不挂死
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly alerts?: AlertService,
  ) {}

  decide(prompt: string, opts: { forcedTier?: ModelTier; hint?: 'fast' | 'best' } = {}): RoutingDecision {
    if (opts.forcedTier) {
      return {
        tier: opts.forcedTier,
        model: TIER_TO_MODEL[opts.forcedTier],
        reason: 'user forced',
        signals: { forced: true },
      };
    }

    const text = prompt.toLowerCase();
    const length = prompt.length;
    const signals: Record<string, number | boolean> = { length };

    const isShort = length < 80;
    const isLong = length > 800;
    const hasMultiStep = /完整上架|一条龙|全流程|端到端|launch.*and|和.*一起做/i.test(prompt);
    const hasAnalysis = /分析|对比|为什么|怎么优化|优化建议|why|how to optimize|compare/i.test(prompt);
    const hasCreative = /创意|文案|起标题|起名|写一段|copy(?:writ|writing)/i.test(prompt);
    const hasCode = /```|SELECT |UPDATE |INSERT |function\s+\w+\(/i.test(prompt);
    const hasSimpleLookup = isShort && /^(what|where|when|list|show|有哪些|是什么|哪里)/i.test(prompt.trim());
    const hasComplexReasoning = /推理|推导|step by step|系统设计|architect|根据.*?推断/i.test(prompt);

    signals.has_multi_step = hasMultiStep;
    signals.has_analysis = hasAnalysis;
    signals.has_creative = hasCreative;
    signals.has_code = hasCode;
    signals.has_simple_lookup = hasSimpleLookup;
    signals.has_complex_reasoning = hasComplexReasoning;

    if (opts.hint === 'best') {
      return this.pick('opus', 'user hint: best', signals);
    }
    if (opts.hint === 'fast') {
      return this.pick('haiku', 'user hint: fast', signals);
    }

    // 决策树
    if (hasMultiStep || hasComplexReasoning || isLong) {
      return this.pick('opus', 'multi-step / complex reasoning / long prompt', signals);
    }
    if (hasAnalysis || hasCreative || hasCode || (length > 200 && length <= 800)) {
      return this.pick('sonnet', 'analysis / creative / code / medium length', signals);
    }
    if (hasSimpleLookup || isShort) {
      return this.pick('haiku', 'simple lookup or short prompt', signals);
    }

    // 默认 sonnet 兜底
    return this.pick('sonnet', 'default fallback', signals);
  }

  private pick(tier: ModelTier, reason: string, signals: Record<string, number | boolean | string>): RoutingDecision {
    const opusCost = PRICE_PER_1K_USD.opus.in + PRICE_PER_1K_USD.opus.out;
    const pickCost = PRICE_PER_1K_USD[tier].in + PRICE_PER_1K_USD[tier].out;
    const estSavingsPct = +((1 - pickCost / opusCost) * 100).toFixed(1);
    return { tier, model: TIER_TO_MODEL[tier], reason, signals, estSavingsPct };
  }

  /** 估算一段消息的 token + 成本 */
  estimate(text: string, tier: ModelTier): { tokens: number; usd: number } {
    const tokens = Math.ceil(text.length / 4);
    const price = PRICE_PER_1K_USD[tier];
    const usd = (tokens / 1000) * (price.in + price.out) / 2;
    return { tokens, usd: +usd.toFixed(6) };
  }

  /**
   * 预算守门：LLM call 前检查 tenant 月度花费。
   *   - 超 hard cap → 抛 ForbiddenException（业务层捕获，告诉用户预算用完）
   *   - 超 soft cap → 强降到 haiku（最便宜档）+ 告警
   *   - 未设预算 → 直接放行
   * 返回最终决策（可能强降到的 tier）+ 当前 spent。
   */
  async checkBudget(
    tenantId: string,
    requestedTier: ModelTier,
  ): Promise<{ tier: ModelTier; capped: boolean; spent: number; soft: number; hard: number | null }> {
    if (!this.prisma) return { tier: requestedTier, capped: false, spent: 0, soft: Infinity, hard: null };
    const b = await this.loadBudget(tenantId);
    if (!b) return { tier: requestedTier, capped: false, spent: 0, soft: Infinity, hard: null };

    if (b.hard != null && b.monthSpentUsd >= b.hard) {
      // 硬限：彻底停服
      throw new ForbiddenException(
        `LLM monthly budget exhausted (spent $${b.monthSpentUsd.toFixed(2)} ≥ hard cap $${b.hard.toFixed(2)})`,
      );
    }
    if (b.monthSpentUsd >= b.soft) {
      // 软限：强降 Haiku（首次跨过阈值时告警）
      if (requestedTier !== 'haiku') {
        this.alerts?.send({
          dedupeKey: `llm.budget.soft-cap:${tenantId}`,
          severity: 'warning',
          title: 'Tenant LLM budget soft cap reached — downgrading to Haiku',
          body: `Tenant ${tenantId} has spent $${b.monthSpentUsd.toFixed(2)} this month, ≥ soft cap $${b.soft.toFixed(2)}. All LLM calls forced to haiku until month end or cap raised.`,
          fields: {
            tenantId,
            spentUsd: b.monthSpentUsd.toFixed(2),
            softCapUsd: b.soft.toFixed(2),
            hardCapUsd: b.hard?.toFixed(2) ?? 'none',
          },
          // 个性化收件：tenant owner 也会收到这封邮件（如果配置了）
          toEmail: b.notifyEmail ?? undefined,
        });
      }
      return { tier: 'haiku', capped: true, spent: b.monthSpentUsd, soft: b.soft, hard: b.hard };
    }
    return { tier: requestedTier, capped: false, spent: b.monthSpentUsd, soft: b.soft, hard: b.hard };
  }

  /** 缓存 60s 的当月花费 + 预算配置 */
  private async loadBudget(tenantId: string): Promise<{
    soft: number;
    hard: number | null;
    notifyEmail: string | null;
    monthSpentUsd: number;
  } | null> {
    const hit = this.budgetCache.get(tenantId);
    if (hit && hit.expiresAt > Date.now()) return hit;
    if (!this.prisma) return null;

    const row = await this.prisma.llmBudget.findUnique({ where: { tenantId } });
    if (!row) {
      // 没设预算：缓存 null 别让每次 LLM call 都查
      this.budgetCache.set(tenantId, {
        soft: Infinity,
        hard: null,
        notifyEmail: null,
        monthSpentUsd: 0,
        expiresAt: Date.now() + this.BUDGET_CACHE_MS,
      });
      return null;
    }
    // 算当月已花（UTC 自然月）
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const agg = await this.prisma.modelUsage.aggregate({
      where: { tenantId, createdAt: { gte: monthStart } },
      _sum: { actualUsdMicro: true },
    });
    const monthSpentUsd = Number(agg._sum.actualUsdMicro ?? 0n) / 1_000_000;
    const cached = {
      soft: row.softCapUsd,
      hard: row.hardCapUsd,
      notifyEmail: row.notifyEmail,
      monthSpentUsd,
      expiresAt: Date.now() + this.BUDGET_CACHE_MS,
    };
    this.budgetCache.set(tenantId, cached);
    return cached;
  }

  /** 写预算（admin / billing 调用） */
  async setBudget(input: {
    tenantId: string;
    softCapUsd: number;
    hardCapUsd?: number | null;
    notifyEmail?: string | null;
    updatedBy?: string;
  }) {
    if (!this.prisma) throw new Error('prisma not available');
    const row = await this.prisma.llmBudget.upsert({
      where: { tenantId: input.tenantId },
      create: {
        tenantId: input.tenantId,
        softCapUsd: input.softCapUsd,
        hardCapUsd: input.hardCapUsd ?? null,
        notifyEmail: input.notifyEmail ?? null,
        updatedBy: input.updatedBy ?? null,
      },
      update: {
        softCapUsd: input.softCapUsd,
        hardCapUsd: input.hardCapUsd,
        notifyEmail: input.notifyEmail,
        updatedBy: input.updatedBy,
      },
    });
    this.budgetCache.delete(input.tenantId); // 立即失效
    return row;
  }

  async listBudgets() {
    if (!this.prisma) return [];
    return this.prisma.llmBudget.findMany({ orderBy: { updatedAt: 'desc' }, take: 200 });
  }

  /** 列表带当下 spent —— 一次 SQL 算所有 tenant 当月支出，避免 N+1 */
  async listBudgetsWithSpent() {
    if (!this.prisma) return [];
    const budgets = await this.prisma.llmBudget.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    if (!budgets.length) return [];

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const rows = await this.prisma.modelUsage.groupBy({
      by: ['tenantId'],
      where: {
        tenantId: { in: budgets.map((b) => b.tenantId) },
        createdAt: { gte: monthStart },
      },
      _sum: { actualUsdMicro: true },
    });
    const spentByTenant = new Map<string, number>();
    for (const r of rows) {
      if (r.tenantId) spentByTenant.set(r.tenantId, Number(r._sum.actualUsdMicro ?? 0n) / 1_000_000);
    }
    return budgets.map((b) => ({
      ...b,
      monthSpentUsd: +(spentByTenant.get(b.tenantId) ?? 0).toFixed(4),
    }));
  }

  async deleteBudget(tenantId: string): Promise<{ deleted: boolean }> {
    if (!this.prisma) throw new Error('prisma not available');
    await this.prisma.llmBudget.delete({ where: { tenantId } }).catch(() => {});
    this.budgetCache.delete(tenantId);
    return { deleted: true };
  }

  /**
   * 推荐 soft/hard cap：基于该 tenant 过去 N 天的日均消耗，再投影成月度。
   *
   * 算法:
   *   1. 拉最近 90 天每日总成本 (model_usage 原始表 group by date)
   *   2. 估算月度消费 = (sum / window_days) * 30
   *   3. 用 P75 那天的开销当上限信号（避免被 1-2 天异常拖偏，但留出一定增长 buffer）
   *   4. softCap = ceil(monthlyEstimate * 1.5)   —— 比预估高 50%，给业务正常波动
   *   5. hardCap = softCap * 2                    —— 真异常时拦截，比软限多一倍
   *
   * 用法: 前端"应用建议值"按钮回填表单，admin 微调后再保存。
   */
  async recommendBudget(tenantId: string, windowDays = 90): Promise<{
    tenantId: string;
    windowDays: number;
    sampleDays: number;
    avgDailyUsd: number;
    p75DailyUsd: number;
    projectedMonthlyUsd: number;
    softCapUsd: number;
    hardCapUsd: number;
    confidence: 'low' | 'medium' | 'high';
  }> {
    if (!this.prisma) {
      throw new Error('prisma not available');
    }
    const since = new Date(Date.now() - windowDays * 86400_000);

    // 按天聚合 actualUsdMicro
    const rows = await this.prisma.$queryRaw<Array<{ day: Date; usd_micro: bigint }>>`
      SELECT date_trunc('day', created_at)::date AS day,
             COALESCE(SUM(actual_usd_micro), 0)::bigint AS usd_micro
      FROM model_usage
      WHERE tenant_id = ${tenantId}::uuid
        AND created_at >= ${since}
      GROUP BY 1
      ORDER BY 1 ASC
    `;
    const dailyUsd = rows.map((r) => Number(r.usd_micro) / 1_000_000);
    const sampleDays = dailyUsd.length;

    if (sampleDays === 0) {
      return {
        tenantId,
        windowDays,
        sampleDays: 0,
        avgDailyUsd: 0,
        p75DailyUsd: 0,
        projectedMonthlyUsd: 0,
        softCapUsd: 10, // 给一个安全的最小值
        hardCapUsd: 20,
        confidence: 'low',
      };
    }

    const sum = dailyUsd.reduce((s, x) => s + x, 0);
    const avg = sum / sampleDays;
    // P75 —— 25% 最高的日子里最低的那个
    const sorted = [...dailyUsd].sort((a, b) => a - b);
    const p75 = sorted[Math.floor(sorted.length * 0.75)] ?? avg;

    // 投影：用 avg 算月度（不被极端天拖偏），但用 p75 作 sanity check 取 max
    const projectedMonthly = Math.max(avg * 30, p75 * 30 * 0.8);

    // 进位到整美元 + 给 50% buffer
    const softCap = Math.max(10, Math.ceil(projectedMonthly * 1.5));
    const hardCap = softCap * 2;

    // confidence: 样本越多越靠谱
    const confidence = sampleDays >= 30 ? 'high' : sampleDays >= 7 ? 'medium' : 'low';

    return {
      tenantId,
      windowDays,
      sampleDays,
      avgDailyUsd: +avg.toFixed(4),
      p75DailyUsd: +p75.toFixed(4),
      projectedMonthlyUsd: +projectedMonthly.toFixed(2),
      softCapUsd: softCap,
      hardCapUsd: hardCap,
      confidence,
    };
  }

  /**
   * 一次 LLM 调用结束后写埋点。actualUsdMicro / baselineOpusUsdMicro 都是微美元（usd * 1e6 取整），
   * 这样可以用 BigInt 累加全公司的成本不丢精度。fire-and-forget — 失败只 log，不影响业务。
   */
  record(input: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    tenantId?: string;
    userId?: string;
    conversationId?: string;
    routerReason?: string;
  }): void {
    if (!this.prisma) return;
    const tier = modelToTier(input.model);
    const price = PRICE_PER_1K_USD[tier];
    const opusPrice = PRICE_PER_1K_USD.opus;
    const actualUsd =
      (input.inputTokens / 1000) * price.in + (input.outputTokens / 1000) * price.out;
    const opusUsd =
      (input.inputTokens / 1000) * opusPrice.in + (input.outputTokens / 1000) * opusPrice.out;
    const actualMicro = Math.round(actualUsd * 1_000_000);
    const opusMicro = Math.round(opusUsd * 1_000_000);

    this.prisma.modelUsage
      .create({
        data: {
          tenantId: input.tenantId ?? null,
          userId: input.userId ?? null,
          conversationId: input.conversationId ?? null,
          model: input.model,
          tier,
          routerReason: input.routerReason ?? null,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          actualUsdMicro: BigInt(actualMicro),
          baselineOpusUsdMicro: BigInt(opusMicro),
        },
      })
      .catch((e) => this.logger.warn(`record() failed: ${e.message}`));
  }

  /**
   * Rollup 任务：把 model_usage 原始表按 (day, tenantId, tier) 聚合写到 model_usage_daily。
   * 默认刷新今天 + 昨天两天（小时 cron 调用），手动可以指定 dayOffset。
   * SQL 直接做 GROUP BY + ON CONFLICT upsert，避免内存解析。
   */
  async rollupDaily(opts: { backfillDays?: number } = {}) {
    if (!this.prisma) return { rolled: 0 };
    const backfill = Math.min(opts.backfillDays ?? 2, 30); // 最多回填 30 天，防误用
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - (backfill - 1));

    // PostgreSQL: 一条语句完成 ON CONFLICT 覆盖。day = date_trunc('day', created_at) UTC。
    const rows = await this.prisma.$executeRaw`
      INSERT INTO model_usage_daily (day, tenant_id, tier, calls, input_tokens, output_tokens, actual_usd_micro, baseline_opus_usd_micro, computed_at)
      SELECT
        date_trunc('day', created_at)::date AS day,
        tenant_id,
        tier,
        COUNT(*)::int                                  AS calls,
        COALESCE(SUM(input_tokens), 0)::bigint         AS input_tokens,
        COALESCE(SUM(output_tokens), 0)::bigint        AS output_tokens,
        COALESCE(SUM(actual_usd_micro), 0)::bigint     AS actual_usd_micro,
        COALESCE(SUM(baseline_opus_usd_micro), 0)::bigint AS baseline_opus_usd_micro,
        NOW()                                          AS computed_at
      FROM model_usage
      WHERE created_at >= ${since}
      GROUP BY 1, 2, 3
      ON CONFLICT (day, tenant_id, tier) DO UPDATE
        SET calls                  = EXCLUDED.calls,
            input_tokens           = EXCLUDED.input_tokens,
            output_tokens          = EXCLUDED.output_tokens,
            actual_usd_micro       = EXCLUDED.actual_usd_micro,
            baseline_opus_usd_micro = EXCLUDED.baseline_opus_usd_micro,
            computed_at            = NOW()
    `;
    return { rolled: Number(rows), since };
  }

  /**
   * Breakdown：按 (user, model) / (model only) / (tenant) 切片看流量分布。
   * 用于 admin 排查"谁在烧 Opus"。直接走 model_usage 原始表（不走 rollup —— user 维度 rollup 太碎）
   * 范围限制最多 30 天 + take 200 防止扫全表。
   */
  async breakdown(opts: {
    dimension: 'user' | 'model' | 'tenant';
    days?: number;
    tenantId?: string;
    limit?: number;
  }) {
    if (!this.prisma) return { rows: [] };
    const days = Math.min(opts.days ?? 7, 30);
    const since = new Date(Date.now() - days * 86400_000);
    const limit = Math.min(opts.limit ?? 50, 200);

    // groupBy 字段按 dimension 选；user 时同时 group model 看每人偏好哪档
    const by: any =
      opts.dimension === 'user' ? ['userId', 'model', 'tier'] :
      opts.dimension === 'tenant' ? ['tenantId', 'tier'] :
      ['model', 'tier'];

    const rows = await this.prisma.modelUsage.groupBy({
      by,
      where: {
        createdAt: { gte: since },
        ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
      },
      _count: { _all: true },
      _sum: { actualUsdMicro: true, baselineOpusUsdMicro: true, inputTokens: true, outputTokens: true },
      orderBy: { _sum: { actualUsdMicro: 'desc' } } as any,
      take: limit,
    });

    return {
      dimension: opts.dimension,
      days,
      tenantId: opts.tenantId ?? null,
      rows: rows.map((r: any) => {
        const actual = Number(r._sum.actualUsdMicro ?? 0n);
        const baseline = Number(r._sum.baselineOpusUsdMicro ?? 0n);
        const out: any = {
          calls: r._count._all,
          inputTokens: r._sum.inputTokens ?? 0,
          outputTokens: r._sum.outputTokens ?? 0,
          actualUsd: +(actual / 1_000_000).toFixed(4),
          baselineOpusUsd: +(baseline / 1_000_000).toFixed(4),
          savedUsd: +((baseline - actual) / 1_000_000).toFixed(4),
        };
        if (opts.dimension === 'user') {
          out.userId = r.userId;
          out.model = r.model;
          out.tier = r.tier;
        } else if (opts.dimension === 'tenant') {
          out.tenantId = r.tenantId;
          out.tier = r.tier;
        } else {
          out.model = r.model;
          out.tier = r.tier;
        }
        return out;
      }),
    };
  }

  /**
   * 看板用：从 rollup 表里取每日 series。比 savingsReport 快很多（已经聚合好了）。
   * 没有 rollup 数据时返回空 series（cron 还没跑过）—— 前端会显示空状态。
   */
  async dailyCostSeries(days = 30, tenantId?: string) {
    if (!this.prisma) return { days, tenantId: tenantId ?? null, series: [] };
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - (days - 1));

    const rows = await this.prisma.modelUsageDaily.findMany({
      where: {
        day: { gte: since },
        ...(tenantId ? { tenantId } : { tenantId: null }),
      },
      orderBy: [{ day: 'asc' }, { tier: 'asc' }],
    });

    // 透视成 wide format —— 每天一行: { day, actualUsd: {haiku, sonnet, opus}, baselineUsd, savedUsd, calls }
    const byDay = new Map<string, any>();
    for (const r of rows) {
      const k = r.day.toISOString().slice(0, 10);
      if (!byDay.has(k)) {
        byDay.set(k, {
          day: k,
          actualUsd: { haiku: 0, sonnet: 0, opus: 0 },
          baselineOpusUsd: 0,
          totalActualUsd: 0,
          totalSavedUsd: 0,
          calls: { haiku: 0, sonnet: 0, opus: 0 },
        });
      }
      const e = byDay.get(k);
      const actual = +(Number(r.actualUsdMicro) / 1_000_000).toFixed(4);
      const baseline = +(Number(r.baselineOpusUsdMicro) / 1_000_000).toFixed(4);
      const tier = r.tier as 'haiku' | 'sonnet' | 'opus';
      e.actualUsd[tier] = actual;
      e.calls[tier] = r.calls;
      e.baselineOpusUsd += baseline;
      e.totalActualUsd += actual;
      e.totalSavedUsd += baseline - actual;
    }
    return {
      days,
      tenantId: tenantId ?? null,
      series: Array.from(byDay.values()).map((d) => ({
        ...d,
        baselineOpusUsd: +d.baselineOpusUsd.toFixed(4),
        totalActualUsd: +d.totalActualUsd.toFixed(4),
        totalSavedUsd: +d.totalSavedUsd.toFixed(4),
      })),
    };
  }

  /**
   * 省钱报表：最近 N 天的实际成本 vs 假设全 Opus 的基线 vs 节省金额。
   * 按 tier 分组，方便看流量分布是否符合预期（理想是 50% haiku / 35% sonnet / 15% opus）。
   */
  async savingsReport(days = 30, tenantId?: string) {
    if (!this.prisma) return { days, tenantId, byTier: [], totals: null };
    const since = new Date(Date.now() - days * 86400_000);
    const rows = await this.prisma.modelUsage.groupBy({
      by: ['tier'],
      where: { createdAt: { gte: since }, ...(tenantId ? { tenantId } : {}) },
      _sum: { actualUsdMicro: true, baselineOpusUsdMicro: true, inputTokens: true, outputTokens: true },
      _count: { _all: true },
    });
    const byTier = rows.map((r) => {
      const actual = Number(r._sum.actualUsdMicro ?? 0n);
      const baseline = Number(r._sum.baselineOpusUsdMicro ?? 0n);
      return {
        tier: r.tier,
        calls: r._count._all,
        inputTokens: r._sum.inputTokens ?? 0,
        outputTokens: r._sum.outputTokens ?? 0,
        actualUsd: +(actual / 1_000_000).toFixed(4),
        baselineUsd: +(baseline / 1_000_000).toFixed(4),
        savedUsd: +((baseline - actual) / 1_000_000).toFixed(4),
        savedPct: baseline > 0 ? +(((baseline - actual) / baseline) * 100).toFixed(1) : 0,
      };
    });
    const totalCalls = byTier.reduce((s, r) => s + r.calls, 0);
    const totals =
      totalCalls > 0
        ? {
            calls: totalCalls,
            actualUsd: +byTier.reduce((s, r) => s + r.actualUsd, 0).toFixed(4),
            baselineUsd: +byTier.reduce((s, r) => s + r.baselineUsd, 0).toFixed(4),
            savedUsd: +byTier.reduce((s, r) => s + r.savedUsd, 0).toFixed(4),
            savedPct:
              byTier.reduce((s, r) => s + r.baselineUsd, 0) > 0
                ? +(
                    (byTier.reduce((s, r) => s + r.savedUsd, 0) /
                      byTier.reduce((s, r) => s + r.baselineUsd, 0)) *
                    100
                  ).toFixed(1)
                : 0,
            tierMix: Object.fromEntries(
              byTier.map((r) => [r.tier, +((r.calls / totalCalls) * 100).toFixed(1)]),
            ),
          }
        : null;
    return { days, tenantId: tenantId ?? null, byTier, totals };
  }

  /**
   * 给 MCP tool 决策时调用：把工具自身的 preferredTier 当 baseline，再根据 prompt 做调档。
   *   规则:
   *     1. 用户硬性 forcedTier 优先
   *     2. user hint=best → opus, hint=fast → 不低于 baseline 但选 haiku
   *     3. 否则取 max(toolBaseline, promptBased)
   *        e.g. memory_recall 默认 haiku，但 prompt 含"分析一下我历史偏好"会被 escalate 到 sonnet
   *
   * 这样：简单工具不会因为 prompt 复杂被强升级，复杂工具不会因为 prompt 简单被强降级。
   */
  pickForTool(
    toolBaseline: ModelTier | undefined,
    prompt: string,
    opts: { forcedTier?: ModelTier; hint?: 'fast' | 'best' } = {},
  ): RoutingDecision {
    const promptDecision = this.decide(prompt, opts);
    if (opts.forcedTier) return promptDecision;
    if (!toolBaseline) return promptDecision;

    const order: Record<ModelTier, number> = { haiku: 0, sonnet: 1, opus: 2 };
    const finalTier =
      order[promptDecision.tier] >= order[toolBaseline] ? promptDecision.tier : toolBaseline;
    if (finalTier === promptDecision.tier) {
      return {
        ...promptDecision,
        reason: `${promptDecision.reason} (tool baseline ${toolBaseline} unchanged)`,
        signals: { ...promptDecision.signals, tool_baseline: toolBaseline },
      };
    }
    return this.pick(finalTier, `escalated to tool baseline ${toolBaseline}`, {
      ...promptDecision.signals,
      tool_baseline: toolBaseline,
      prompt_tier: promptDecision.tier,
    });
  }
}
