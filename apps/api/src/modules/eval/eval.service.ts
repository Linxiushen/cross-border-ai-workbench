import { BadRequestException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';
import { EvalCase, EvalCaseResult, EvalReport, BUILTIN_DATASETS } from './eval.types';
import { ModelGatewayService } from '../model-gateway/model-gateway.service';
import { abortable } from '../../common/abortable';
import { evalBudgets, EvalRunTimeoutError, executeEvalCase, interruptedEvalCase, MAX_EVAL_RUN_MS, normalizeEvalCases } from './eval-execution';

interface EvalRunOptions { tenantId: string; userId: string; datasetId: string; connectionId?: string; modelId?: string; signal?: AbortSignal }
interface ActiveEval { controller: AbortController; drained: Promise<void> }

/**
 * EvalService — 有界、安全工具测试集 + 确定性断言 + 回归比较
 *
 * 设计：
 *   - 用显式选择的模型跑每个 case（独立归档 conversation）
 *   - 仅授予已核查的本地计算/规则工具，不自动批准外部或生成工具
 *   - 实时收集 tool_use_start + text_delta
 *   - 评估 assertions：expectedTools / mustContain / mustNotContain
 *   - 写入 EvalRun，可以跟历史 baseline 对比
 */
@Injectable()
export class EvalService {
  private readonly logger = new Logger(EvalService.name);
  private readonly active = new Set<ActiveEval>();
  private stopping = false;
  private draining?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
    @Optional() private readonly gateway?: ModelGatewayService,
  ) {}

  /** Stop new cases before Agent/Prisma shutdown and await final report writes. */
  stopAndDrain(): Promise<void> {
    if (this.draining) return this.draining;
    this.stopping = true;
    const active = [...this.active];
    this.draining = Promise.all(active.map((run) => run.drained)).then(() => undefined);
    for (const run of active) run.controller.abort(new Error('评测服务正在停止'));
    return this.draining;
  }

  onModuleDestroy(): Promise<void> { return this.stopAndDrain(); }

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
    const cases = normalizeEvalCases(opts.cases);
    if (typeof opts.name !== 'string' || !opts.name.trim() || opts.name.length > 200) throw new BadRequestException('评测集名称需为 1–200 字符');
    if (opts.description !== undefined && (typeof opts.description !== 'string' || opts.description.length > 2000)) throw new BadRequestException('评测集说明不能超过 2000 字符');
    return this.prisma.evalDataset.create({
      data: { tenantId: opts.tenantId, name: opts.name.trim(), description: opts.description, cases: cases as any },
    });
  }

  async run(opts: EvalRunOptions): Promise<EvalReport> {
    if (this.stopping) throw new ServiceUnavailableException('评测服务正在停止');
    const budgets = evalBudgets();
    const controller = new AbortController();
    let drained!: () => void;
    const active: ActiveEval = { controller, drained: new Promise<void>((resolve) => { drained = resolve; }) };
    this.active.add(active);
    const abort = () => controller.abort(opts.signal?.reason);
    opts.signal?.addEventListener('abort', abort, { once: true });
    if (opts.signal?.aborted) abort();
    const timer = setTimeout(() => controller.abort(new EvalRunTimeoutError()), budgets.runTimeoutMs);
    let cases: EvalCase[] = [];
    const results: EvalCaseResult[] = [];
    let runId: string | undefined;
    let model: string | undefined;
    try {
      const signal = controller.signal;
      signal.throwIfAborted();
      const ds = await abortable(() => this.prisma.evalDataset.findUnique({ where: { id: opts.datasetId } }), signal);
      signal.throwIfAborted();
      if (!ds || (!ds.isPublic && ds.tenantId !== opts.tenantId)) throw new NotFoundException();
      cases = normalizeEvalCases(ds.cases, budgets.maxCases);
      const connectionId = opts.connectionId?.trim();
      if (!connectionId) throw new BadRequestException('运行评测前请先选择模型连接');
      if (!this.gateway) throw new ServiceUnavailableException('模型网关不可用');
      const target = await abortable(() => this.gateway!.resolve(opts.tenantId, connectionId, opts.modelId?.trim() || undefined), signal);
      signal.throwIfAborted();
      model = target.modelId;
      const run = await this.prisma.evalRun.create({ data: { tenantId: opts.tenantId, datasetId: ds.id, model, agentRuntime: 'gateway', totalCases: cases.length } });
      runId = run.id;
      signal.throwIfAborted();
      for (const c of cases) {
        signal.throwIfAborted();
        results.push(await executeEvalCase(this.prisma, this.agent, c, { tenantId: opts.tenantId, userId: opts.userId,
          connectionId, modelId: model!, signal, caseTimeoutMs: budgets.caseTimeoutMs }));
      }
      signal.throwIfAborted();
      const status = results.some((result) => result.errorCode) ? 'failed' : 'done';
      const report = this.report(cases.length, results, { runId, status, model, connectionId });
      // Once terminal persistence starts, let it finish even if the client leaves.
      await this.saveReport(runId!, report);
      return report;
    } catch (error) {
      if (runId) {
        const code = controller.signal.reason instanceof EvalRunTimeoutError ? 'run_timeout' : controller.signal.aborted ? 'canceled' : 'execution_failed';
        for (const c of cases.slice(results.length)) results.push(interruptedEvalCase(c, code === 'run_timeout' ? '评测运行超时，未继续执行' : '评测已中断，未继续执行', code));
        const report = this.report(cases.length, results, { runId, status: 'failed', model, connectionId: opts.connectionId?.trim() });
        try { await this.saveReport(runId, report); }
        catch { this.logger.error('Unable to persist the failed evaluation report; stale-run recovery remains available'); }
      }
      throw error;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
      this.active.delete(active);
      drained();
    }
  }

  private report(totalCases: number, details: EvalCaseResult[], metadata: Partial<EvalReport>): EvalReport {
    const passed = details.filter((result) => result.passed).length;
    return { totalCases, passed, failed: totalCases - passed, avgScore: details.reduce((sum, result) => sum + result.score, 0) / Math.max(1, totalCases), details, ...metadata };
  }

  private saveReport(runId: string, report: EvalReport) {
    return this.prisma.evalRun.update({ where: { id: runId }, data: { status: report.status!, passed: report.passed, failed: report.failed,
      avgScore: report.avgScore, results: report.details as any, finishedAt: new Date() } });
  }

  /** A crashed process cannot run finally. Reconcile old records on tenant reads. */
  private async reconcileStaleRuns(tenantId: string) {
    await this.prisma.evalRun.updateMany({ where: { tenantId, status: 'running', startedAt: { lt: new Date(Date.now() - MAX_EVAL_RUN_MS - 60_000) } },
      data: { status: 'failed', finishedAt: new Date() } });
  }

  async listRuns(tenantId: string, limit = 20) {
    await this.reconcileStaleRuns(tenantId);
    return this.prisma.evalRun.findMany({
      where: { tenantId },
      include: { dataset: { select: { name: true } } },
      orderBy: { startedAt: 'desc' },
      take: limit,
    });
  }

  async getRun(tenantId: string, runId: string) {
    await this.reconcileStaleRuns(tenantId);
    const r = await this.prisma.evalRun.findFirst({ where: { id: runId, tenantId }, include: { dataset: true } });
    if (!r) throw new NotFoundException();
    return r;
  }

  /** 与最近一个同 dataset 的 run 比较，检测回归 */
  async detectRegression(tenantId: string, datasetId: string): Promise<{ baseline?: any; latest?: any; regression: boolean; deltaScore?: number }> {
    const dataset = await this.prisma.evalDataset.findFirst({ where: { id: datasetId, OR: [{ tenantId }, { isPublic: true }] }, select: { id: true } });
    if (!dataset) throw new NotFoundException();
    const runs = await this.prisma.evalRun.findMany({
      where: { datasetId, tenantId, status: 'done' },
      orderBy: { startedAt: 'desc' },
      take: 2,
    });
    if (runs.length < 2) return { regression: false };
    const [latest, baseline] = runs;
    const deltaScore = (latest.avgScore ?? 0) - (baseline.avgScore ?? 0);
    return { baseline, latest, regression: deltaScore < -0.05, deltaScore };
  }
}
