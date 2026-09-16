import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';

/**
 * ArenaService — head-to-head model comparison.
 *
 * 设计动机:
 *   - /benchmark (=`BenchmarkService`) 跑同一 prompt 在历史多次运行中累积对比
 *   - Arena (本文件) 在一次请求内并发跑多个候选 model，立即在 UI 上 side-by-side 展示
 *
 * 实现:
 *   - 每个 variant: 启动一个 throwaway conversation, 调 AgentService.converse
 *   - 通过 env override 切换 model：我们把 process.env.ANTHROPIC_MODEL 临时改一下
 *     —— 注意单进程下并发会互相覆盖，因此 variants 必须串行
 *   - LLM 不可用时返回 mock outputs (BENCHMARK_DISABLE_LLM=1 或 ANTHROPIC_API_KEY 缺失)
 *
 * 写库:
 *   - BenchmarkArenaRun: 一次 task 一行
 *   - BenchmarkArenaResult: 每个 variant 一行
 */

export type ArenaModelKey =
  | 'claude-haiku-4-5'
  | 'claude-sonnet-4-6'
  | 'claude-opus-4-7'
  | 'deepseek-chat'
  | 'mock';

interface ArenaModelMeta {
  key: ArenaModelKey;
  label: string;
  runtimeEnvModel: string;
  pricing: { in: number; out: number }; // USD per 1k tokens
  /** mock fallback prefix used when LLM disabled */
  mockPersona: string;
}

export const ARENA_MODELS: ArenaModelMeta[] = [
  {
    key: 'claude-haiku-4-5',
    label: 'Claude Haiku 4.5',
    runtimeEnvModel: 'claude-haiku-4-5-20251001',
    pricing: { in: 0.0008, out: 0.004 },
    mockPersona: '[haiku · 简洁速答]',
  },
  {
    key: 'claude-sonnet-4-6',
    label: 'Claude Sonnet 4.6',
    runtimeEnvModel: 'claude-sonnet-4-6',
    pricing: { in: 0.003, out: 0.015 },
    mockPersona: '[sonnet · 结构化展开]',
  },
  {
    key: 'claude-opus-4-7',
    label: 'Claude Opus 4.7',
    runtimeEnvModel: 'claude-opus-4-7',
    pricing: { in: 0.015, out: 0.075 },
    mockPersona: '[opus · 多视角推理]',
  },
  {
    key: 'deepseek-chat',
    label: 'DeepSeek Chat',
    runtimeEnvModel: 'deepseek-chat',
    pricing: { in: 0.00014, out: 0.00028 },
    mockPersona: '[deepseek · 低成本对照组]',
  },
  {
    key: 'mock',
    label: 'Mock Baseline',
    runtimeEnvModel: 'mock',
    pricing: { in: 0, out: 0 },
    mockPersona: '[mock · 规则版]',
  },
];

const MAX_OUTPUT_PREVIEW = 4000;
const MAX_VARIANTS = 4;

export interface ArenaVariantResult {
  id: string;
  model: string;
  modelLabel: string;
  output: string;
  latencyMs: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  errorMessage: string | null;
  finishedAt: Date;
  /** UI 评分（与 latency / cost / output length 综合） */
  score: number;
}

export interface ArenaRunDetail {
  id: string;
  tenantId: string;
  task: string;
  models: string[];
  status: string;
  createdAt: Date;
  finishedAt: Date | null;
  results: ArenaVariantResult[];
  winnerModel: string | null;
}

@Injectable()
export class ArenaService {
  private readonly logger = new Logger(ArenaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
  ) {}

  listModels() {
    return ARENA_MODELS.map((m) => ({ key: m.key, label: m.label, pricing: m.pricing }));
  }

  async run(opts: { tenantId: string; userId: string; task: string; models: string[] }): Promise<ArenaRunDetail> {
    const task = (opts.task ?? '').trim();
    if (!task) throw new BadRequestException('task is required');
    if (!Array.isArray(opts.models) || opts.models.length === 0) {
      throw new BadRequestException('at least one model is required');
    }
    if (opts.models.length > MAX_VARIANTS) {
      throw new BadRequestException(`max ${MAX_VARIANTS} models per run`);
    }

    const requested = opts.models
      .map((k) => ARENA_MODELS.find((m) => m.key === k || m.runtimeEnvModel === k))
      .filter((m): m is ArenaModelMeta => !!m);
    if (requested.length === 0) throw new BadRequestException('no valid models in selection');

    const run = await this.prisma.benchmarkArenaRun.create({
      data: {
        tenantId: opts.tenantId,
        task,
        models: requested.map((m) => m.key),
        status: 'running',
      },
    });

    const llmDisabled =
      !process.env.ANTHROPIC_API_KEY ||
      process.env.BENCHMARK_DISABLE_LLM === '1' ||
      process.env.AGENT_RUNTIME !== 'anthropic';

    // 串行跑 —— 每个 variant 临时切 env
    const results: ArenaVariantResult[] = [];
    const savedEnvModel = process.env.ANTHROPIC_MODEL;
    const savedEnvOverride = process.env.LLM_MODEL_OVERRIDE;
    try {
      for (const m of requested) {
        const variant = llmDisabled || m.key === 'mock'
          ? await this.runMockVariant(opts.tenantId, m, task)
          : await this.runLiveVariant(opts.tenantId, opts.userId, m, task);
        const saved = await this.prisma.benchmarkArenaResult.create({
          data: {
            runId: run.id,
            model: m.key,
            output: variant.output.slice(0, 8000),
            latencyMs: variant.latencyMs,
            costUsd: variant.costUsd,
            tokensIn: variant.tokensIn,
            tokensOut: variant.tokensOut,
            errorMessage: variant.errorMessage,
          },
        });
        results.push({
          id: saved.id,
          model: m.key,
          modelLabel: m.label,
          output: variant.output,
          latencyMs: variant.latencyMs,
          costUsd: variant.costUsd,
          tokensIn: variant.tokensIn,
          tokensOut: variant.tokensOut,
          errorMessage: variant.errorMessage,
          finishedAt: saved.finishedAt,
          score: this.scoreVariant(variant),
        });
      }
    } finally {
      if (savedEnvModel === undefined) delete process.env.ANTHROPIC_MODEL;
      else process.env.ANTHROPIC_MODEL = savedEnvModel;
      if (savedEnvOverride === undefined) delete process.env.LLM_MODEL_OVERRIDE;
      else process.env.LLM_MODEL_OVERRIDE = savedEnvOverride;
    }

    const finishedAt = new Date();
    await this.prisma.benchmarkArenaRun.update({
      where: { id: run.id },
      data: { status: 'done', finishedAt },
    });

    return {
      id: run.id,
      tenantId: run.tenantId,
      task,
      models: requested.map((m) => m.key),
      status: 'done',
      createdAt: run.createdAt,
      finishedAt,
      results,
      winnerModel: this.pickWinner(results),
    };
  }

  async list(tenantId: string) {
    const rows = await this.prisma.benchmarkArenaRun.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: { results: true },
    });
    return rows.map((r) => ({
      id: r.id,
      task: r.task,
      models: r.models as string[],
      status: r.status,
      createdAt: r.createdAt,
      finishedAt: r.finishedAt,
      variantCount: r.results.length,
      totalCostUsd: +r.results.reduce((s, x) => s + x.costUsd, 0).toFixed(5),
      avgLatencyMs:
        r.results.length === 0
          ? 0
          : Math.round(r.results.reduce((s, x) => s + x.latencyMs, 0) / r.results.length),
    }));
  }

  async detail(tenantId: string, id: string): Promise<ArenaRunDetail> {
    const row = await this.prisma.benchmarkArenaRun.findUnique({
      where: { id },
      include: { results: { orderBy: { finishedAt: 'asc' } } },
    });
    if (!row || row.tenantId !== tenantId) throw new NotFoundException('arena run not found');
    const variants: ArenaVariantResult[] = row.results.map((r) => {
      const meta = ARENA_MODELS.find((m) => m.key === r.model);
      return {
        id: r.id,
        model: r.model,
        modelLabel: meta?.label ?? r.model,
        output: r.output,
        latencyMs: r.latencyMs,
        costUsd: r.costUsd,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        errorMessage: r.errorMessage,
        finishedAt: r.finishedAt,
        score: this.scoreVariant({
          output: r.output,
          latencyMs: r.latencyMs,
          costUsd: r.costUsd,
          errorMessage: r.errorMessage,
        }),
      };
    });
    return {
      id: row.id,
      tenantId: row.tenantId,
      task: row.task,
      models: row.models as string[],
      status: row.status,
      createdAt: row.createdAt,
      finishedAt: row.finishedAt,
      results: variants,
      winnerModel: this.pickWinner(variants),
    };
  }

  // ============================================================
  // Variant runners
  // ============================================================

  private async runLiveVariant(
    tenantId: string,
    userId: string,
    meta: ArenaModelMeta,
    prompt: string,
  ): Promise<Omit<ArenaVariantResult, 'id' | 'model' | 'modelLabel' | 'finishedAt' | 'score'>> {
    process.env.ANTHROPIC_MODEL = meta.runtimeEnvModel;
    process.env.LLM_MODEL_OVERRIDE = meta.runtimeEnvModel;
    const t0 = Date.now();
    let output = '';
    let errorMessage: string | null = null;

    try {
      const conv = await this.prisma.conversation.create({
        data: { tenantId, userId, title: `[arena:${meta.key}] ${prompt.slice(0, 32)}` },
      });
      await new Promise<void>((resolve) => {
        this.agent
          .converse({ conversationId: conv.id, tenantId, userId, userText: prompt })
          .subscribe({
            next: (e: any) => {
              if (e?.type === 'text_delta' && typeof e.delta === 'string') output += e.delta;
            },
            error: (err: any) => {
              errorMessage = err?.message ?? String(err);
              resolve();
            },
            complete: () => resolve(),
          });
      });
    } catch (err: any) {
      errorMessage = err?.message ?? String(err);
    }

    const latencyMs = Date.now() - t0;
    const tokensIn = Math.ceil(prompt.length / 4);
    const tokensOut = Math.ceil(output.length / 4);
    const costUsd = +(
      (tokensIn / 1000) * meta.pricing.in +
      (tokensOut / 1000) * meta.pricing.out
    ).toFixed(6);

    return {
      output: output.slice(0, MAX_OUTPUT_PREVIEW),
      latencyMs,
      costUsd,
      tokensIn,
      tokensOut,
      errorMessage,
    };
  }

  private async runMockVariant(
    _tenantId: string,
    meta: ArenaModelMeta,
    prompt: string,
  ): Promise<Omit<ArenaVariantResult, 'id' | 'model' | 'modelLabel' | 'finishedAt' | 'score'>> {
    // 模拟 latency: opus 最慢, haiku 最快
    const baseLatency =
      meta.key === 'claude-opus-4-7' ? 1800
        : meta.key === 'claude-sonnet-4-6' ? 1100
        : meta.key === 'claude-haiku-4-5' ? 450
        : meta.key === 'deepseek-chat' ? 900
        : 120;
    const jitter = Math.round(Math.random() * 250);
    const latencyMs = baseLatency + jitter;

    const verbosity =
      meta.key === 'claude-opus-4-7' ? 3
        : meta.key === 'claude-sonnet-4-6' ? 2
        : meta.key === 'claude-haiku-4-5' ? 1
        : meta.key === 'deepseek-chat' ? 2
        : 1;

    const body = this.synthesizeMockOutput(prompt, verbosity);
    const output = `${meta.mockPersona}\n\n${body}`;
    const tokensIn = Math.ceil(prompt.length / 4);
    const tokensOut = Math.ceil(output.length / 4);
    const costUsd = +(
      (tokensIn / 1000) * meta.pricing.in +
      (tokensOut / 1000) * meta.pricing.out
    ).toFixed(6);

    // 模拟 latency 真等待
    await new Promise((r) => setTimeout(r, Math.min(latencyMs, 1200)));

    return {
      output,
      latencyMs,
      costUsd,
      tokensIn,
      tokensOut,
      errorMessage: null,
    };
  }

  private synthesizeMockOutput(prompt: string, verbosity: 1 | 2 | 3): string {
    const trimmed = prompt.replace(/\s+/g, ' ').trim().slice(0, 240);
    const summary = `针对 "${trimmed}" 的回应`;
    if (verbosity === 1) {
      return [
        summary,
        '1. 拆解需求 → 关键变量识别',
        '2. 给出最直接的可执行答案',
        '完成。',
      ].join('\n');
    }
    if (verbosity === 2) {
      return [
        summary,
        '',
        '步骤拆解:',
        '  - 明确目标受众与衡量指标',
        '  - 列出 2-3 个候选方案，标注权衡',
        '  - 选定首选，给出落地步骤',
        '',
        '风险与缓解:',
        '  - 数据不足 → 加一周观察期',
        '  - 预算超支 → 设上限并按 ACOS 自动降价',
      ].join('\n');
    }
    return [
      summary,
      '',
      '## 多视角推理',
      '  - **市场角度**: 评估品类成熟度、季节性、竞争密度',
      '  - **运营角度**: 库存周转、广告成本、退货率假设',
      '  - **用户角度**: 价值主张提炼、痛点优先级排序',
      '',
      '## 推荐路径',
      '  1. 建立 baseline 指标',
      '  2. A/B 测试两个落地方案',
      '  3. 根据 14 天结果决定 scale 或 pivot',
      '',
      '## 不确定性',
      '  - 当前没有看到历史转化数据，以下数字为假设',
      '  - 如能提供品类+地区+预算，可给出更精确预测',
    ].join('\n');
  }

  // ============================================================
  // Scoring
  // ============================================================

  /**
   * 综合 score:
   *   + 有 output 加分
   *   + output 长度合理 (200-2000 字最佳)
   *   - latency 高扣分 (>2s)
   *   - cost 高扣分 (>$0.01)
   *   - 出错严重扣分
   */
  private scoreVariant(v: { output: string; latencyMs: number; costUsd: number; errorMessage: string | null }): number {
    if (v.errorMessage) return -10;
    let s = 50;
    const len = v.output.length;
    if (len === 0) s -= 30;
    else if (len < 200) s += 5;
    else if (len < 2000) s += 15;
    else s += 8;
    s -= Math.min(20, v.latencyMs / 200);
    s -= Math.min(15, v.costUsd * 1000);
    return +s.toFixed(1);
  }

  private pickWinner(results: ArenaVariantResult[]): string | null {
    if (results.length === 0) return null;
    const top = [...results].sort((a, b) => b.score - a.score)[0];
    return top.score > 0 ? top.model : null;
  }
}
