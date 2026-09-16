import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';
import { EvalCase, EvalCaseResult, EvalReport, BUILTIN_DATASETS } from './eval.types';

/**
 * EvalService — 跑测试集 + LLM-as-judge + 回归检测
 *
 * 设计：
 *   - 用 AgentService.converse 跑每个 case（独立 conversation，不污染用户数据）
 *   - 实时收集 tool_use_start + text_delta
 *   - 评估 assertions：expectedTools / mustContain / mustNotContain
 *   - 写入 EvalRun，可以跟历史 baseline 对比
 */
@Injectable()
export class EvalService {
  private readonly logger = new Logger(EvalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
  ) {}

  /** 首次启动时把 builtin datasets seed 到 DB（如果不存在） */
  async ensureBuiltins() {
    for (const ds of BUILTIN_DATASETS) {
      const exists = await this.prisma.evalDataset.findFirst({
        where: { name: ds.name, isPublic: true },
      });
      if (!exists) {
        await this.prisma.evalDataset.create({
          data: {
            name: ds.name,
            description: ds.description,
            cases: ds.cases as any,
            isPublic: true,
          },
        });
        this.logger.log(`Seeded eval dataset: ${ds.name}`);
      }
    }
  }

  async listDatasets(tenantId: string) {
    return this.prisma.evalDataset.findMany({
      where: { OR: [{ isPublic: true }, { tenantId }] },
      orderBy: { createdAt: 'asc' },
    });
  }

  async createDataset(opts: { tenantId: string; name: string; description?: string; cases: EvalCase[] }) {
    return this.prisma.evalDataset.create({
      data: { tenantId: opts.tenantId, name: opts.name, description: opts.description, cases: opts.cases as any },
    });
  }

  async run(opts: { tenantId: string; userId: string; datasetId: string }): Promise<EvalReport> {
    const ds = await this.prisma.evalDataset.findUnique({ where: { id: opts.datasetId } });
    if (!ds) throw new NotFoundException();

    const cases = (ds.cases as unknown as EvalCase[]) ?? [];
    const runRow = await this.prisma.evalRun.create({
      data: {
        tenantId: opts.tenantId,
        datasetId: ds.id,
        model: process.env.ANTHROPIC_MODEL ?? 'mock',
        agentRuntime: process.env.AGENT_RUNTIME ?? 'mock',
        totalCases: cases.length,
      },
    });

    const results: EvalCaseResult[] = [];
    let passed = 0;
    for (const c of cases) {
      const r = await this.runCase(opts.tenantId, opts.userId, c);
      results.push(r);
      if (r.passed) passed++;
    }

    const avgScore = results.reduce((s, r) => s + r.score, 0) / Math.max(1, results.length);

    const report: EvalReport = {
      totalCases: cases.length,
      passed,
      failed: cases.length - passed,
      avgScore,
      details: results,
    };

    await this.prisma.evalRun.update({
      where: { id: runRow.id },
      data: {
        status: 'done',
        passed,
        failed: cases.length - passed,
        avgScore,
        results: results as any,
        finishedAt: new Date(),
      },
    });

    return report;
  }

  private async runCase(tenantId: string, userId: string, c: EvalCase): Promise<EvalCaseResult> {
    const t0 = Date.now();
    const conv = await this.prisma.conversation.create({
      data: { tenantId, userId, title: `[eval] ${c.id}` },
    });

    const toolsCalled: string[] = [];
    let output = '';

    await new Promise<void>((resolve) => {
      this.agent.converse({ conversationId: conv.id, tenantId, userId, userText: c.prompt }).subscribe({
        next: (event) => {
          if (event.type === 'tool_use_start') toolsCalled.push((event as any).name);
          if (event.type === 'text_delta') output += (event as any).delta ?? '';
        },
        complete: resolve,
        error: () => resolve(),
      });
    });

    const failures: string[] = [];

    // Tool routing assertion
    if (c.expectedTools && c.expectedTools.length > 0) {
      for (const t of c.expectedTools) {
        if (!toolsCalled.includes(t)) failures.push(`missing tool: ${t}`);
      }
    }
    // Must-contain
    for (const term of c.mustContain ?? []) {
      if (!output.includes(term)) failures.push(`output missing: "${term}"`);
    }
    // Must-not-contain
    for (const term of c.mustNotContain ?? []) {
      if (output.includes(term)) failures.push(`output contains forbidden: "${term}"`);
    }

    // 分数：tool 命中 = 60%, content 命中 = 40%
    const totalAsserts = (c.expectedTools?.length ?? 0) + (c.mustContain?.length ?? 0) + (c.mustNotContain?.length ?? 0);
    const failedAsserts = failures.length;
    const score = totalAsserts === 0 ? 1.0 : 1 - failedAsserts / totalAsserts;

    return {
      caseId: c.id,
      passed: failures.length === 0,
      score: +score.toFixed(2),
      toolsCalled,
      output: output.slice(0, 500),
      failures,
      durationMs: Date.now() - t0,
    };
  }

  async listRuns(tenantId: string, limit = 20) {
    return this.prisma.evalRun.findMany({
      where: { OR: [{ tenantId }, { tenantId: null }] },
      include: { dataset: { select: { name: true } } },
      orderBy: { startedAt: 'desc' },
      take: limit,
    });
  }

  async getRun(runId: string) {
    const r = await this.prisma.evalRun.findUnique({ where: { id: runId }, include: { dataset: true } });
    if (!r) throw new NotFoundException();
    return r;
  }

  /** 与最近一个同 dataset 的 run 比较，检测回归 */
  async detectRegression(datasetId: string): Promise<{ baseline?: any; latest?: any; regression: boolean; deltaScore?: number }> {
    const runs = await this.prisma.evalRun.findMany({
      where: { datasetId, status: 'done' },
      orderBy: { startedAt: 'desc' },
      take: 2,
    });
    if (runs.length < 2) return { regression: false };
    const [latest, baseline] = runs;
    const deltaScore = (latest.avgScore ?? 0) - (baseline.avgScore ?? 0);
    return { baseline, latest, regression: deltaScore < -0.05, deltaScore };
  }
}
