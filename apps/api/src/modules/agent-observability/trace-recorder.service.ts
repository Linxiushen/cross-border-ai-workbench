import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';

export interface OpenRunInput {
  tenantId: string;
  conversationId: string;
  messageId?: string;
  model?: string;
}

export interface CloseRunInput {
  runTraceId: string;
  status: 'done' | 'failed';
  totalTokensIn?: number;
  totalTokensOut?: number;
  totalCostUsd?: number;
  errorReason?: string;
}

export interface ToolStartInput {
  tenantId: string;
  runTraceId: string;
  toolName: string;
  input?: any;
  parentSpanId?: string;
}

export interface ToolEndInput {
  spanId: string;
  status: 'ok' | 'error';
  output?: any;
  costUsd?: number;
  errorMessage?: string;
}

/**
 * TraceRecorderService —— Agent run + tool span 持久化
 *
 * 设计：
 *  - openRun 在每次 converse 入口创建一行 AgentRunTrace（status=running）
 *  - recordToolStart / recordToolEnd 围绕每一次 tool_use 调用闭环写 ToolCallSpan
 *  - closeRun 在 runtime 结束（成功 / 失败）时收尾，写 endedAt + durationMs + 汇总 token/cost
 *  - 所有方法 fail-safe：异常只 logger.warn，绝不抛出影响主对话流
 */
@Injectable()
export class TraceRecorderService {
  private readonly logger = new Logger(TraceRecorderService.name);
  // 内存缓存 spanId → startedAt（recordToolEnd 用来算 durationMs）
  private readonly spanStarts = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  async openRun(input: OpenRunInput): Promise<string | null> {
    try {
      const row = await this.prisma.agentRunTrace.create({
        data: {
          tenantId: input.tenantId,
          conversationId: input.conversationId,
          messageId: input.messageId,
          model: input.model,
          status: 'running',
          startedAt: new Date(),
        },
      });
      return row.id;
    } catch (err: any) {
      this.logger.warn(`openRun failed: ${err?.message ?? err}`);
      return null;
    }
  }

  async closeRun(input: CloseRunInput): Promise<void> {
    if (!input.runTraceId) return;
    try {
      const row = await this.prisma.agentRunTrace.findUnique({ where: { id: input.runTraceId } });
      if (!row) return;
      const endedAt = new Date();
      const durationMs = endedAt.getTime() - row.startedAt.getTime();
      await this.prisma.agentRunTrace.update({
        where: { id: input.runTraceId },
        data: {
          status: input.status,
          endedAt,
          durationMs,
          totalTokensIn: input.totalTokensIn ?? row.totalTokensIn,
          totalTokensOut: input.totalTokensOut ?? row.totalTokensOut,
          totalCostUsd: input.totalCostUsd ?? row.totalCostUsd,
          errorReason: input.errorReason,
        },
      });
    } catch (err: any) {
      this.logger.warn(`closeRun failed: ${err?.message ?? err}`);
    }
  }

  async recordToolStart(input: ToolStartInput): Promise<string | null> {
    try {
      const id = randomUUID();
      const startedAt = new Date();
      this.spanStarts.set(id, startedAt.getTime());
      await this.prisma.toolCallSpan.create({
        data: {
          id,
          tenantId: input.tenantId,
          runTraceId: input.runTraceId,
          toolName: input.toolName,
          inputJson: input.input ?? undefined,
          status: 'running',
          startedAt,
          parentSpanId: input.parentSpanId,
        },
      });
      return id;
    } catch (err: any) {
      this.logger.warn(`recordToolStart failed: ${err?.message ?? err}`);
      return null;
    }
  }

  async recordToolEnd(input: ToolEndInput): Promise<void> {
    if (!input.spanId) return;
    try {
      const endedAt = new Date();
      const started = this.spanStarts.get(input.spanId);
      this.spanStarts.delete(input.spanId);
      const durationMs = started ? endedAt.getTime() - started : 0;
      await this.prisma.toolCallSpan.update({
        where: { id: input.spanId },
        data: {
          status: input.status,
          outputJson: input.output ?? undefined,
          endedAt,
          durationMs,
          costUsd: input.costUsd,
          errorMessage: input.errorMessage,
        },
      });
    } catch (err: any) {
      this.logger.warn(`recordToolEnd failed: ${err?.message ?? err}`);
    }
  }

  // ─── Query helpers used by controller ──────────────────────

  async listRuns(opts: { tenantId: string; conversationId?: string; status?: string; limit?: number }) {
    return this.prisma.agentRunTrace.findMany({
      where: {
        tenantId: opts.tenantId,
        ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
        ...(opts.status ? { status: opts.status } : {}),
      },
      orderBy: { startedAt: 'desc' },
      take: Math.min(opts.limit ?? 100, 200),
    });
  }

  async getRun(tenantId: string, id: string) {
    const run = await this.prisma.agentRunTrace.findUnique({ where: { id } });
    if (!run || run.tenantId !== tenantId) return null;
    const spans = await this.prisma.toolCallSpan.findMany({
      where: { runTraceId: id, tenantId },
      orderBy: { startedAt: 'asc' },
    });
    return { run, spans };
  }

  /** 列出本租户最近活跃的 conversation（按最近一次 run 排序） */
  async listConversations(tenantId: string, limit = 50) {
    const rows = await this.prisma.agentRunTrace.groupBy({
      by: ['conversationId'],
      where: { tenantId },
      _count: { _all: true },
      _max: { startedAt: true },
      orderBy: { _max: { startedAt: 'desc' } },
      take: limit,
    });
    return rows.map((r) => ({
      conversationId: r.conversationId,
      runCount: r._count._all,
      lastRunAt: r._max.startedAt,
    }));
  }

  /** 最近 N 天每日 cost / token / 调用次数 */
  async costSeries(tenantId: string, days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    const runs = await this.prisma.agentRunTrace.findMany({
      where: { tenantId, startedAt: { gte: since } },
      select: { startedAt: true, totalCostUsd: true, totalTokensIn: true, totalTokensOut: true },
    });
    const buckets = new Map<string, { day: string; costUsd: number; tokensIn: number; tokensOut: number; runs: number }>();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000);
      const key = d.toISOString().slice(0, 10);
      buckets.set(key, { day: key, costUsd: 0, tokensIn: 0, tokensOut: 0, runs: 0 });
    }
    for (const r of runs) {
      const key = r.startedAt.toISOString().slice(0, 10);
      const b = buckets.get(key);
      if (!b) continue;
      b.costUsd += r.totalCostUsd ?? 0;
      b.tokensIn += r.totalTokensIn ?? 0;
      b.tokensOut += r.totalTokensOut ?? 0;
      b.runs += 1;
    }
    return Array.from(buckets.values());
  }

  /** 按 model 聚合 cost / 调用次数（最近 N 天） */
  async costByModel(tenantId: string, days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    const grouped = await this.prisma.agentRunTrace.groupBy({
      by: ['model'],
      where: { tenantId, startedAt: { gte: since }, model: { not: null } },
      _sum: { totalCostUsd: true, totalTokensIn: true, totalTokensOut: true },
      _count: { _all: true },
    });
    return grouped
      .map((g) => ({
        model: g.model ?? 'unknown',
        costUsd: g._sum.totalCostUsd ?? 0,
        tokensIn: g._sum.totalTokensIn ?? 0,
        tokensOut: g._sum.totalTokensOut ?? 0,
        runs: g._count._all,
      }))
      .sort((a, b) => b.costUsd - a.costUsd);
  }

  /** 按 tool 名聚合 cost / 调用次数（基于 ToolCallSpan，最近 N 天） */
  async costByTool(tenantId: string, days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    const grouped = await this.prisma.toolCallSpan.groupBy({
      by: ['toolName'],
      where: { tenantId, startedAt: { gte: since } },
      _sum: { costUsd: true, durationMs: true },
      _count: { _all: true },
    });
    return grouped
      .map((g) => ({
        toolName: g.toolName,
        costUsd: g._sum.costUsd ?? 0,
        avgDurationMs:
          g._count._all > 0 ? Math.round((g._sum.durationMs ?? 0) / g._count._all) : 0,
        calls: g._count._all,
      }))
      .sort((a, b) => b.calls - a.calls);
  }

  /** Run 时长 percentile (p50 / p95 / p99) 与 token / cost 平均（最近 N 天） */
  async latencyPercentiles(tenantId: string, days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    const runs = await this.prisma.agentRunTrace.findMany({
      where: { tenantId, startedAt: { gte: since }, durationMs: { not: null } },
      select: { durationMs: true, totalCostUsd: true, totalTokensIn: true, totalTokensOut: true },
    });
    const durations = runs
      .map((r) => r.durationMs ?? 0)
      .filter((d) => d > 0)
      .sort((a, b) => a - b);
    const pct = (p: number) => {
      if (durations.length === 0) return 0;
      const idx = Math.min(durations.length - 1, Math.floor((p / 100) * durations.length));
      return durations[idx];
    };
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    return {
      sampleSize: runs.length,
      durationMs: { p50: pct(50), p95: pct(95), p99: pct(99) },
      avgCostUsd: runs.length > 0 ? sum(runs.map((r) => r.totalCostUsd ?? 0)) / runs.length : 0,
      avgTokensIn: runs.length > 0 ? Math.round(sum(runs.map((r) => r.totalTokensIn ?? 0)) / runs.length) : 0,
      avgTokensOut: runs.length > 0 ? Math.round(sum(runs.map((r) => r.totalTokensOut ?? 0)) / runs.length) : 0,
    };
  }

  /** Top-20 最贵的 span（最近 N 天，按 cost 降序） */
  async topSpans(tenantId: string, days = 7, limit = 20) {
    const since = new Date(Date.now() - days * 86400_000);
    const spans = await this.prisma.toolCallSpan.findMany({
      where: { tenantId, startedAt: { gte: since } },
      orderBy: [{ costUsd: 'desc' }, { durationMs: 'desc' }],
      take: Math.min(50, Math.max(1, limit)),
      select: {
        id: true,
        toolName: true,
        durationMs: true,
        costUsd: true,
        status: true,
        startedAt: true,
        runTraceId: true,
      },
    });
    return spans;
  }
}
