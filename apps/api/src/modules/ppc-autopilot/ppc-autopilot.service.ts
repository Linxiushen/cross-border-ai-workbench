import { Injectable, Logger, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { CreateGoalDto, ListDecisionsQueryDto, PpcObjective } from './dto/ppc-autopilot.dto';

type DecisionAction = 'bidUp' | 'bidDown' | 'pauseKeyword' | 'addNegative' | 'dayparting';
type RiskTier = 'low' | 'med' | 'high';
type DecisionStatus = 'pending' | 'approved' | 'applied' | 'rejected';

interface DraftedDecision {
  action: DecisionAction;
  targetEntityType: string;
  targetEntityId: string;
  deltaJson: Record<string, any>;
  predictedImpact: Record<string, any>;
  rationale: string;
  riskTier: RiskTier;
}

/**
 * PpcAutopilotService — goal-driven bid engine + negative-term harvester.
 *
 * 决策流水:
 *   1. tickGoal: 拉 AmazonAdCampaign 最新指标 → 跑确定性 bid engine (启发式) →
 *      LLM 给每条决策写 rationale (可审计) → 高风险标 pending 等审批 → 低风险直接 applied.
 *   2. harvestNegatives: LLM 把 search-term 分类 (brand / intent / irrelevant)，
 *      irrelevant 直接生成 negative 提案.
 *
 * 租户隔离: 每个查询都按 tenantId 过滤；跨表读 AmazonAdCampaign 通过 account.tenantId 校验。
 * 没接真 Ads SP-API 时 applyDecision 走 DB-only 更新 (status=applied, appliedAt=now)，
 * 真同步留给 amazon-sp-api 层。
 */
@Injectable()
export class PpcAutopilotService {
  private readonly logger = new Logger(PpcAutopilotService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
  ) {}

  // ───────────────────── Goals ─────────────────────

  async createGoal(tenantId: string, dto: CreateGoalDto) {
    await this.assertCampaignTenant(dto.campaignId, tenantId);
    const goal = await (this.prisma as any).ppcGoal.create({
      data: {
        tenantId,
        campaignId: dto.campaignId,
        objective: dto.objective,
        target: dto.target,
        guardrails: dto.guardrails ?? {},
        status: 'active',
      },
    });
    return goal;
  }

  async listGoals(tenantId: string) {
    const goals = await (this.prisma as any).ppcGoal.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const out: any[] = [];
    for (const g of goals) {
      const camp = await this.prisma.amazonAdCampaign.findUnique({
        where: { id: g.campaignId },
        select: { name: true, acos7d: true, spendCents7d: true, salesCents7d: true, state: true },
      });
      out.push({
        ...g,
        campaignName: camp?.name ?? null,
        currentAcos: camp?.acos7d ?? null,
        spendCents7d: camp?.spendCents7d ?? 0,
        salesCents7d: camp?.salesCents7d ?? 0,
        campaignState: camp?.state ?? null,
        gap: this.computeGap(g.objective as PpcObjective, g.target, camp?.acos7d ?? null),
      });
    }
    return out;
  }

  private computeGap(obj: PpcObjective, target: number, currentAcos: number | null): number | null {
    if (obj === 'acos' && currentAcos != null) return +(currentAcos - target).toFixed(2);
    return null;
  }

  // ───────────────────── Tick (core) ─────────────────────

  /**
   * tickGoal: 单次决策循环.
   * - 启发式 bid engine 产出候选动作 (使用 ACOS gap / CTR / 花费阈值)
   * - LLM 给每条写 rationale 并复核 risk tier（审计可追溯）
   * - 低风险 → 自动 apply；高风险 → 写 pending 等用户审批
   */
  async tickGoal(tenantId: string, goalId: string): Promise<any[]> {
    const goal = await (this.prisma as any).ppcGoal.findUnique({ where: { id: goalId } });
    if (!goal) throw new NotFoundException('Goal not found');
    if (goal.tenantId !== tenantId) throw new ForbiddenException('Goal tenant mismatch');

    const campaign = await this.prisma.amazonAdCampaign.findUnique({
      where: { id: goal.campaignId },
      select: {
        id: true, name: true, state: true, amazonCampaignId: true,
        impressions7d: true, clicks7d: true, spendCents7d: true, salesCents7d: true,
        acos7d: true, ctr7d: true, dailyBudgetCents: true,
        campaignType: true, targetingType: true,
        account: { select: { lwaClientId: true, lastSyncAt: true } },
      },
    });
    if (!campaign) throw new NotFoundException('AmazonAdCampaign disappeared');

    // Honest provenance for the underlying ad metrics: ads-sync currently seeds
    // AmazonAdCampaign rows via mockCampaigns() (amazonCampaignId 形如 "mock-<mkt>-<i>")
    // whenever no real Amazon Ads API token is wired. Treat metrics as real only
    // when the campaign id is NOT a mock placeholder AND the account looks connected.
    const isMockCampaign = String((campaign as any).amazonCampaignId ?? '').startsWith('mock-');
    const adsConnected = !isMockCampaign && !!(campaign as any).account?.lwaClientId;

    const guardrails = (goal.guardrails ?? {}) as {
      maxBidChangePct?: number; maxDailyBudgetCents?: number; requireApprovalForRisky?: boolean;
    };
    const maxChange = Math.min(Math.max(guardrails.maxBidChangePct ?? 0.2, 0), 1);
    const requireApproval = guardrails.requireApprovalForRisky !== false;

    const drafts = this.runBidEngine(goal, campaign, maxChange);

    // LLM 给每条决策写 rationale，并允许它把 medium 提升到 high（审计 / 双校验）
    const enriched = await this.enrichRationales(goal, campaign, drafts);

    const created: any[] = [];
    for (const d of enriched) {
      const status: DecisionStatus = d.riskTier === 'high' && requireApproval ? 'pending' : 'applied';
      const row = await (this.prisma as any).ppcDecision.create({
        data: {
          tenantId,
          goalId: goal.id,
          action: d.action,
          targetEntityType: d.targetEntityType,
          targetEntityId: d.targetEntityId,
          deltaJson: d.deltaJson,
          predictedImpact: d.predictedImpact,
          rationale: d.rationale,
          riskTier: d.riskTier,
          status,
          appliedAt: status === 'applied' ? new Date() : null,
        },
      });
      created.push(row);
    }

    await (this.prisma as any).ppcGoal.update({
      where: { id: goal.id },
      data: { lastRunAt: new Date() },
    });

    // Decorate the returned array with provenance so the MCP tool can label the
    // result honestly: 'cached_real' only when ad metrics came from a live Ads API
    // sync, otherwise 'synthetic' (placeholder metrics from ads-sync mockCampaigns).
    // PpcDecision rows themselves are always real DB writes — captured in `note`.
    (created as any).provenance = {
      source: adsConnected ? ('cached_real' as const) : ('synthetic' as const),
      confidence: adsConnected ? 0.8 : 0.3,
      freshness: ((campaign as any).account?.lastSyncAt ?? new Date()).toISOString?.() ?? new Date().toISOString(),
      note: adsConnected
        ? 'PpcDecision rows are real DB writes. Underlying AmazonAdCampaign metrics came from a live Amazon Ads API sync. ' +
          'rationale + predictedImpact are LLM judgments — treat as suggestions, not forecasts.'
        : 'PpcDecision rows are real DB writes, BUT the underlying AmazonAdCampaign metrics are SYNTHETIC ' +
          '(ads-sync mockCampaigns seeder; no real Amazon Ads API token connected). impressions/clicks/spend are placeholders. ' +
          'rationale + predictedImpact are LLM judgments — treat as suggestions, not forecasts.',
      breakdown: {
        decisions: 'real' as const,
        adMetrics: adsConnected ? ('cached_real' as const) : ('synthetic' as const),
        rationale: 'estimated' as const,
        predictedImpact: 'estimated' as const,
      },
    };

    return created;
  }

  /**
   * 确定性 bid engine.
   * 不依赖 LLM —— 把目标 + guardrails 翻译成几条经验决策.
   *
   * 规则速记 (acos 目标):
   *   gap > 15pp  → bidDown 20% + 加 negative harvest 提案 (high risk if >30pp)
   *   gap 5..15pp → bidDown 10% (med)
   *   gap < -10pp → 还有预算空间 → bidUp 15% (low)
   *   CTR < 0.3% → pauseKeyword 提案 (high)
   */
  private runBidEngine(
    goal: any,
    camp: any,
    maxChangePct: number,
  ): DraftedDecision[] {
    const out: DraftedDecision[] = [];
    const objective = goal.objective as PpcObjective;
    const target = Number(goal.target);
    const acos = camp.acos7d ?? null;
    const ctr = camp.ctr7d ?? null;
    const baseBidCents = Math.max(Math.round((camp.dailyBudgetCents ?? 0) / 50), 30);

    if (objective === 'acos' && acos != null) {
      const gap = acos - target;
      if (gap > 30) {
        out.push({
          action: 'bidDown',
          targetEntityType: 'campaign',
          targetEntityId: camp.id,
          deltaJson: { pct: -Math.min(maxChangePct, 0.25), fromBidCents: baseBidCents, toBidCents: Math.round(baseBidCents * (1 - Math.min(maxChangePct, 0.25))) },
          predictedImpact: { acosDelta: -Math.min(gap * 0.4, 12), spendDeltaPct: -0.2 },
          rationale: '',
          riskTier: 'high',
        });
      } else if (gap > 15) {
        out.push({
          action: 'bidDown',
          targetEntityType: 'campaign',
          targetEntityId: camp.id,
          deltaJson: { pct: -Math.min(maxChangePct, 0.2), fromBidCents: baseBidCents, toBidCents: Math.round(baseBidCents * (1 - Math.min(maxChangePct, 0.2))) },
          predictedImpact: { acosDelta: -Math.min(gap * 0.35, 8), spendDeltaPct: -0.15 },
          rationale: '',
          riskTier: 'med',
        });
      } else if (gap > 5) {
        out.push({
          action: 'bidDown',
          targetEntityType: 'campaign',
          targetEntityId: camp.id,
          deltaJson: { pct: -Math.min(maxChangePct, 0.1), fromBidCents: baseBidCents, toBidCents: Math.round(baseBidCents * (1 - Math.min(maxChangePct, 0.1))) },
          predictedImpact: { acosDelta: -gap * 0.3, spendDeltaPct: -0.08 },
          rationale: '',
          riskTier: 'low',
        });
      } else if (gap < -10) {
        out.push({
          action: 'bidUp',
          targetEntityType: 'campaign',
          targetEntityId: camp.id,
          deltaJson: { pct: Math.min(maxChangePct, 0.15), fromBidCents: baseBidCents, toBidCents: Math.round(baseBidCents * (1 + Math.min(maxChangePct, 0.15))) },
          predictedImpact: { acosDelta: -gap * 0.2, spendDeltaPct: 0.15, salesDeltaPct: 0.2 },
          rationale: '',
          riskTier: 'low',
        });
      }
    }

    // CTR 太低 → 提示 pause (high risk: 直接停用关键词)
    if (ctr != null && ctr < 0.003 && (camp.clicks7d ?? 0) > 30) {
      out.push({
        action: 'pauseKeyword',
        targetEntityType: 'campaign',
        targetEntityId: camp.id,
        deltaJson: { pauseLowCtr: true, ctrThreshold: 0.003 },
        predictedImpact: { spendDeltaPct: -0.25, impressionsDeltaPct: -0.4 },
        rationale: '',
        riskTier: 'high',
      });
    }

    // 默认推荐：dayparting（低 risk，软优化）
    if (out.length === 0 && (camp.spendCents7d ?? 0) > 1000) {
      out.push({
        action: 'dayparting',
        targetEntityType: 'campaign',
        targetEntityId: camp.id,
        deltaJson: { peakHours: [19, 20, 21, 22], peakMultiplier: 1.3, offPeakMultiplier: 0.7 },
        predictedImpact: { acosDelta: -2, conversionDelta: 0.08 },
        rationale: '',
        riskTier: 'low',
      });
    }

    return out;
  }

  /**
   * LLM 给每条决策写 rationale 并复核 risk tier.
   * 即使 LLM 调用失败，也回退到启发式 rationale —— 决策本身不阻塞.
   */
  private async enrichRationales(
    goal: any,
    camp: any,
    drafts: DraftedDecision[],
  ): Promise<DraftedDecision[]> {
    if (drafts.length === 0) return drafts;

    const schema = z.object({
      decisions: z.array(z.object({
        index: z.number().int().min(0),
        rationale: z.string().min(10).max(400),
        riskTier: z.enum(['low', 'med', 'high']),
      })),
    });

    const summary = drafts.map((d, i) =>
      `[${i}] action=${d.action} delta=${JSON.stringify(d.deltaJson)} initialRisk=${d.riskTier}`,
    ).join('\n');

    const r = await this.structured.completeZod({
      model: 'haiku',
      maxRetries: 1,
      reasonTag: 'ppc_autopilot_rationale',
      tenantId: goal.tenantId,
      system:
        '你是 Amazon PPC 决策审计员。为每条出价/否定/暂停决策写一句简短中文 rationale (≤80 字)，' +
        '并根据上下文(花费、ACOS 偏离度、影响范围)给出 risk tier。pauseKeyword / 单次降价 >25% 一律 high。',
      user:
        `广告活动 ${camp.name} (state=${camp.state}, ACoS=${camp.acos7d ?? 'n/a'}, CTR=${camp.ctr7d ?? 'n/a'})\n` +
        `目标: ${goal.objective}=${goal.target}\n` +
        `候选决策:\n${summary}\n\n` +
        '请按顺序输出每条的 rationale + riskTier。',
      schema,
    });

    if (!r.ok) {
      this.logger.warn(`rationale enrich failed: ${r.error} — falling back to heuristic`);
      return drafts.map((d) => ({
        ...d,
        rationale: this.heuristicRationale(d, goal, camp),
      }));
    }

    const map = new Map<number, { rationale: string; riskTier: RiskTier }>();
    for (const item of r.data.decisions) {
      map.set(item.index, { rationale: item.rationale, riskTier: item.riskTier as RiskTier });
    }
    return drafts.map((d, i) => {
      const enriched = map.get(i);
      if (!enriched) return { ...d, rationale: this.heuristicRationale(d, goal, camp) };
      // LLM 只能 *升级* risk (不允许把 high 降成 low，防越权)
      const finalRisk: RiskTier = riskRank(enriched.riskTier) > riskRank(d.riskTier) ? enriched.riskTier : d.riskTier;
      return { ...d, rationale: enriched.rationale, riskTier: finalRisk };
    });
  }

  private heuristicRationale(d: DraftedDecision, goal: any, camp: any): string {
    if (d.action === 'bidDown') return `ACoS=${camp.acos7d}% 超过目标 ${goal.target}%，按 guardrail 降价 ${Math.abs(((d.deltaJson?.pct ?? 0) * 100)).toFixed(0)}%。`;
    if (d.action === 'bidUp') return `ACoS 远低于目标，存在加价扩量空间 (+${(((d.deltaJson?.pct ?? 0) * 100)).toFixed(0)}%)。`;
    if (d.action === 'pauseKeyword') return `CTR ${(camp.ctr7d ?? 0) * 100}% 低于阈值 0.3%，建议暂停低效关键词。`;
    if (d.action === 'addNegative') return '搜索词报告中检出非意图流量，建议加入否定词。';
    return 'dayparting：把预算集中到晚 19-22 点高转化时段。';
  }

  // ───────────────────── Approve / Apply ─────────────────────

  async applyDecision(tenantId: string, decisionId: string): Promise<{ appliedAt: Date }> {
    const dec = await (this.prisma as any).ppcDecision.findUnique({ where: { id: decisionId } });
    if (!dec) throw new NotFoundException('Decision not found');
    if (dec.tenantId !== tenantId) throw new ForbiddenException('Tenant mismatch');
    if (dec.status === 'applied') return { appliedAt: dec.appliedAt };
    if (dec.status === 'rejected') throw new BadRequestException('Decision already rejected');

    // TODO: 接 amazon-sp-api ads-sync 的 updateBid / pauseKeyword / addNegative
    // 当前实现：DB-only mark applied. amazon-sp-api 层补真同步.
    const appliedAt = new Date();
    await (this.prisma as any).ppcDecision.update({
      where: { id: decisionId },
      data: { status: 'applied', appliedAt },
    });
    this.logger.log(`Applied decision ${decisionId} (${dec.action}) for tenant ${tenantId}`);
    return { appliedAt };
  }

  async rejectDecision(tenantId: string, decisionId: string): Promise<void> {
    const dec = await (this.prisma as any).ppcDecision.findUnique({ where: { id: decisionId } });
    if (!dec) throw new NotFoundException('Decision not found');
    if (dec.tenantId !== tenantId) throw new ForbiddenException('Tenant mismatch');
    if (dec.status === 'applied') throw new BadRequestException('Already applied; cannot reject');
    await (this.prisma as any).ppcDecision.update({
      where: { id: decisionId },
      data: { status: 'rejected' },
    });
  }

  // ───────────────────── List decisions ─────────────────────

  async listDecisions(tenantId: string, filter: ListDecisionsQueryDto): Promise<{ rows: any[]; total: number }> {
    const where: any = { tenantId };
    if (filter.goalId) where.goalId = filter.goalId;
    if (filter.status) where.status = filter.status;
    const take = Math.min(filter.limit ?? 50, 200);
    const skip = Math.max(filter.offset ?? 0, 0);

    const [rows, total] = await Promise.all([
      (this.prisma as any).ppcDecision.findMany({
        where, orderBy: { createdAt: 'desc' }, take, skip,
      }),
      (this.prisma as any).ppcDecision.count({ where }),
    ]);
    return { rows, total };
  }

  // ───────────────────── Negative-term harvester ─────────────────────

  /**
   * harvestNegatives: 用 LLM 把搜索词分类成 (brand / intent / irrelevant) 三类.
   * irrelevant 类直接转成 negative 提案;brand / intent 类原样保留供运营人工判断.
   *
   * 实际跑通需要搜索词报告 (GET_AMAZON_FULFILLED_SEARCH_TERMS_REPORT) —— 这里如果没有
   * 历史数据就用启发式占位 (mock list)，让 demo 可跑.
   */
  async harvestNegatives(
    tenantId: string,
    campaignId: string,
    lookbackDays: number,
  ): Promise<{ terms: Array<{ term: string; classification: string; rationale: string }>; rationales: string[] }> {
    await this.assertCampaignTenant(campaignId, tenantId);

    // 占位 search terms —— 真接入后从 AmazonSearchTermReport 表读
    const candidateTerms = await this.fetchCandidateSearchTerms(campaignId, lookbackDays);
    if (candidateTerms.length === 0) {
      return { terms: [], rationales: ['no search terms in lookback window — connect search-term report'] };
    }

    const schema = z.object({
      items: z.array(z.object({
        term: z.string(),
        classification: z.enum(['brand', 'intent', 'irrelevant']),
        rationale: z.string().min(5).max(200),
      })),
    });

    const r = await this.structured.completeZod({
      model: 'haiku',
      maxRetries: 1,
      reasonTag: 'ppc_negative_harvest',
      tenantId,
      system:
        '你是 Amazon PPC 否定词分析师。对每个搜索词判断:\n' +
        '  brand = 自己/竞品品牌词\n' +
        '  intent = 高购买意图通用词\n' +
        '  irrelevant = 无相关意图、应加否定\n' +
        '只能选这三类之一。给出 ≤30 字理由。',
      user: `请分类以下搜索词:\n${candidateTerms.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
      schema,
    });

    if (!r.ok) {
      this.logger.warn(`harvest LLM failed: ${r.error}`);
      return { terms: [], rationales: [`LLM 分析失败: ${r.error}`] };
    }

    return {
      terms: r.data.items,
      rationales: r.data.items.filter((i) => i.classification === 'irrelevant').map((i) => i.rationale),
    };
  }

  /** Stub: 真接 search-term report 后从 db 读 (按 campaignId + lookback window) */
  private async fetchCandidateSearchTerms(_campaignId: string, _lookbackDays: number): Promise<string[]> {
    // 真实接入: this.prisma.amazonSearchTerm.findMany(...).map(...)
    // demo placeholder —— 等真表落地后替换
    return [
      'yoga mat thick non slip',
      'cheap yoga mat free shipping',
      'lululemon mat',
      'mat for hot yoga',
      'mat cleaner spray',
      'yoga blocks',
      'pilates ring',
      'manduka pro',
    ];
  }

  // ───────────────────── helpers ─────────────────────

  private async assertCampaignTenant(campaignId: string, tenantId: string): Promise<void> {
    const camp = await this.prisma.amazonAdCampaign.findUnique({
      where: { id: campaignId },
      select: { account: { select: { tenantId: true } } },
    });
    if (!camp) throw new NotFoundException(`AmazonAdCampaign not found: ${campaignId}`);
    if (camp.account.tenantId !== tenantId) {
      throw new ForbiddenException('Campaign does not belong to current tenant');
    }
  }
}

function riskRank(r: RiskTier): number {
  return r === 'low' ? 0 : r === 'med' ? 1 : 2;
}
