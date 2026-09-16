import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';

/**
 * BenchmarkService — 同一个任务用多个 model/runtime 跑一遍，对比结果
 *
 * 维度：
 *   - durationMs：响应时间
 *   - tokensIn/Out：成本估算
 *   - toolsCalled：路由正确性
 *   - outputLength + outputPreview
 *   - subjective scoring：让用户在 UI 上投票
 *
 * 模型来源：
 *   - mock（规则版）
 *   - anthropic（claude-sonnet-4-6, opus-4-7, haiku-4-5）
 *   - 后续可加 gpt-4o, gemini-2.0 等
 */

export interface ModelResult {
  model: string;
  durationMs: number;
  output: string;
  toolsCalled: string[];
  error?: string;
  /** 估算每千 token 单价（按 model）* 实际 tokens，单位 USD */
  estCostUsd?: number;
}

interface BenchmarkConfig {
  models: string[];
  taskId: string;
  prompt: string;
}

const COST_PER_1K_TOKENS_USD: Record<string, { in: number; out: number }> = {
  'claude-opus-4-7': { in: 0.015, out: 0.075 },
  'claude-sonnet-4-6': { in: 0.003, out: 0.015 },
  'claude-haiku-4-5-20251001': { in: 0.0008, out: 0.004 },
  mock: { in: 0, out: 0 },
};

/** 内置 benchmark 任务集 */
export const BENCHMARK_TASKS = [
  { id: 'short_research',    prompt: '调研无线耳机选品，列出 top 3 候选' },
  { id: 'short_listing',     prompt: '给瑜伽垫写一个 Amazon US 的 listing' },
  { id: 'critic',            prompt: '审核：100% guaranteed, best price ever, cures back pain' },
  { id: 'full_launch',       prompt: '帮我做完整商品上架：宠物饮水机，主要市场美国' },
  { id: 'reasoning',         prompt: '我月销 100 台耳机 ACOS 是 35%，怎么优化广告？给 3 个具体步骤' },
];

@Injectable()
export class BenchmarkService {
  private readonly logger = new Logger(BenchmarkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
  ) {}

  listTasks() { return BENCHMARK_TASKS; }

  /**
   * 跑一个 benchmark：同 prompt 在多个 model 上跑
   *
   * 注意：当前 AgentRuntime 是单实例，模型由 env 决定。
   * 完整实现需要 runtime 支持每 turn 切换 model。这里 demo 只跑 1 个 runtime
   * 但记录 model 维度（用户可以在 .env 切换后跑多次累积对比）。
   */
  async run(opts: { tenantId: string; userId: string; taskId: string }) {
    const task = BENCHMARK_TASKS.find((t) => t.id === opts.taskId);
    if (!task) throw new Error(`task not found: ${opts.taskId}`);

    const currentModel = process.env.AGENT_RUNTIME === 'anthropic'
      ? (process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6')
      : 'mock';

    const result = await this.runOnceFor(opts.tenantId, opts.userId, task.prompt, currentModel);

    // 找历史上同 taskId 已经跑过的其它 model，组装对比 row
    const recent = await this.prisma.benchmarkRun.findMany({
      where: { taskId: opts.taskId },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    const merged: ModelResult[] = recent[0]?.results
      ? ((recent[0].results as any).results ?? []).filter((r: ModelResult) => r.model !== currentModel)
      : [];
    merged.push(result);

    const totalCost = merged.reduce((s, r) => s + (r.estCostUsd ?? 0), 0);
    const winner = this.pickWinner(merged);

    const row = await this.prisma.benchmarkRun.create({
      data: {
        tenantId: opts.tenantId,
        taskId: opts.taskId,
        prompt: task.prompt,
        models: merged.map((r) => r.model),
        results: { results: merged } as any,
        winnerModel: winner,
        totalCostUsd: totalCost,
      },
    });

    return { id: row.id, taskId: opts.taskId, prompt: task.prompt, results: merged, winnerModel: winner, totalCostUsd: totalCost };
  }

  async list(tenantId: string) {
    return this.prisma.benchmarkRun.findMany({
      where: { OR: [{ tenantId }, { tenantId: null }] },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
  }

  /** 总览：每个模型在所有 task 上的平均表现 */
  async leaderboard(tenantId: string) {
    const runs = await this.prisma.benchmarkRun.findMany({
      where: { OR: [{ tenantId }, { tenantId: null }] },
    });
    const stats: Record<string, { runs: number; totalMs: number; totalCost: number; wins: number; outputs: number }> = {};
    for (const r of runs) {
      const results: ModelResult[] = (r.results as any)?.results ?? [];
      for (const x of results) {
        const s = stats[x.model] ??= { runs: 0, totalMs: 0, totalCost: 0, wins: 0, outputs: 0 };
        s.runs++;
        s.totalMs += x.durationMs;
        s.totalCost += x.estCostUsd ?? 0;
        s.outputs += x.output.length;
        if (r.winnerModel === x.model) s.wins++;
      }
    }
    return Object.entries(stats)
      .map(([model, s]) => ({
        model,
        runs: s.runs,
        avgDurationMs: Math.round(s.totalMs / s.runs),
        avgOutputLen: Math.round(s.outputs / s.runs),
        totalCostUsd: +s.totalCost.toFixed(4),
        winRate: s.runs > 0 ? +(s.wins / s.runs).toFixed(2) : 0,
      }))
      .sort((a, b) => b.winRate - a.winRate);
  }

  private async runOnceFor(tenantId: string, userId: string, prompt: string, model: string): Promise<ModelResult> {
    const t0 = Date.now();
    const conv = await this.prisma.conversation.create({
      data: { tenantId, userId, title: `[bench] ${prompt.slice(0, 24)}` },
    });

    const tools: string[] = [];
    let output = '';

    await new Promise<void>((resolve) => {
      this.agent.converse({ conversationId: conv.id, tenantId, userId, userText: prompt }).subscribe({
        next: (e) => {
          if (e.type === 'tool_use_start') tools.push((e as any).name);
          if (e.type === 'text_delta') output += (e as any).delta ?? '';
        },
        complete: resolve,
        error: () => resolve(),
      });
    });

    const dur = Date.now() - t0;
    const pricing = COST_PER_1K_TOKENS_USD[model] ?? COST_PER_1K_TOKENS_USD.mock;
    // 估算：prompt + output 字符按 4 char/token 算
    const estTokens = (prompt.length + output.length) / 4;
    const estCostUsd = (estTokens / 1000) * (pricing.in + pricing.out) / 2;

    return { model, durationMs: dur, output: output.slice(0, 500), toolsCalled: tools, estCostUsd: +estCostUsd.toFixed(5) };
  }

  /** 简单的 winner 选择：output 最长 + 工具调用最多 + 速度合理 */
  private pickWinner(results: ModelResult[]): string {
    if (results.length === 0) return '';
    const scored = results.map((r) => {
      const score =
        (r.output.length / 100) +
        (r.toolsCalled.length * 2) -
        (r.durationMs / 5000);
      return { model: r.model, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0].model;
  }
}
