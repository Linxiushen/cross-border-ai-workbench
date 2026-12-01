import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { ActionRegistryService } from './action-registry.service';
import { WorkflowSignalBus } from './signals/signal-bus.service';
import { WorkflowDlqService } from './retry/dlq.service';
import { decideRetry, resolvePolicy } from './retry/retry-policy';
import { normalizeError, serializeError, WorkflowError } from './retry/errors';
import { RunEventBus } from './run-stream/run-event-bus';
import { abortable } from '../../common/abortable';

/** Truncate a JSON-serialisable value to a max byte length for live emission. */
function truncateForStream(value: unknown, maxBytes = 4096): { value: any; truncated: boolean } {
  try {
    const json = JSON.stringify(value);
    if (json == null) return { value: null, truncated: false };
    if (json.length <= maxBytes) return { value, truncated: false };
    return {
      value: { _truncated: true, preview: json.slice(0, maxBytes) },
      truncated: true,
    };
  } catch {
    return { value: { _unserialisable: true }, truncated: true };
  }
}
import {
  WorkflowDefinition,
  WorkflowNode,
  planExecution,
  resolveTemplate,
  evalCondition,
  ActionContext,
  ActionResult,
} from './types';

const DEFAULT_NODE_TIMEOUT_SEC = 60;
const MAX_RUN_SECONDS = 30 * 60; // 整 run 30 分钟硬上限
const PAUSE_POLL_MS = 1000;      // run paused 时 executor 每秒 check 一次 resume
const MAX_PAUSE_MS = 24 * 60 * 60 * 1000; // 24h 最长 pause,避免悬挂

type FinalStatus = 'succeeded' | 'failed' | 'timeout' | 'canceled';

/**
 * Executor —— 按 layer 并行执行 DAG, 现在带 Stream A 升级:
 *   - SignalBus 集成: layer 边界 drainUnconsumed → cancel/pause/resume
 *   - 真正的 RetryPolicy(per-node typed errors / backoff / jitter / allowlist)
 *   - try_catch 区域错误路由: tryScope 内节点失败时,跳到 catchNodeId,
 *     而不是 fail-fast;catch 节点能通过 upstream[<scopeId>] 读 error 详情
 *   - DeadLetter 队列: 节点彻底失败 + node.deadLetter 时入队
 *   - 子工作流: call_workflow action 通过 ctx.services.executor 递归调用,
 *     parentRunId/parentNodeId 留痕
 *   - wait_event: 把 run 标 waiting,layer 间继续推进其他独立分支
 *
 * 向后兼容:
 *   - 老的 node.retries 仍生效(被 resolvePolicy 翻译)
 *   - parallel_map / loop_until / manual_input / noop 行为不变
 *   - 没有 retryPolicy 的节点 = 不重试(maxAttempts=1) — 与旧行为一致
 */
@Injectable()
export class WorkflowExecutorService {
  private readonly logger = new Logger(WorkflowExecutorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly actions: ActionRegistryService,
    private readonly signalBus: WorkflowSignalBus,
    private readonly dlq: WorkflowDlqService,
    private readonly runEvents: RunEventBus,
  ) {}

  async runWorkflow(input: {
    workflowId: string;
    versionId: string;
    tenantId: string;
    triggeredBy: string;
    inputs: Record<string, any>;
    definition: WorkflowDefinition;
    /** Stream A: sub-workflow linkage */
    parentRunId?: string;
    parentNodeId?: string;
    /** Allow caller to pre-create the run row (call_workflow fire-and-forget) */
    existingRunId?: string;
  }): Promise<{ runId: string; status: FinalStatus; outputs: any }> {
    // 创建或复用 run row
    let runId: string;
    if (input.existingRunId) {
      const updated = await this.prisma.workflowRun.update({
        where: { id: input.existingRunId },
        data: { status: 'running', startedAt: new Date() },
      });
      runId = updated.id;
    } else {
      const run = await this.prisma.workflowRun.create({
        data: {
          workflowId: input.workflowId,
          versionId: input.versionId,
          tenantId: input.tenantId,
          triggeredBy: input.triggeredBy,
          inputs: input.inputs as any,
          status: 'running',
          startedAt: new Date(),
          parentRunId: input.parentRunId,
          parentNodeId: input.parentNodeId,
        },
      });
      runId = run.id;
    }
    const t0 = Date.now();

    // Stream D: announce run start so live SSE subscribers can paint the
    // empty Gantt waterfall and any pending status pill before any node fires.
    this.runEvents.emit(runId, 'run.started', {
      workflowId: input.workflowId,
      versionId: input.versionId,
      tenantId: input.tenantId,
      parentRunId: input.parentRunId ?? null,
      parentNodeId: input.parentNodeId ?? null,
      nodeCount: input.definition?.nodes?.length ?? 0,
    });

    let plan;
    try {
      plan = planExecution(input.definition);
    } catch (e: any) {
      await this.markRunFinal(runId, 'failed', null, `plan_error: ${e.message}`, t0);
      this.runEvents.emit(runId, 'run.failed', {
        durationMs: Date.now() - t0,
        error: `plan_error: ${e.message}`,
      });
      return { runId, status: 'failed', outputs: { error: e.message } };
    }

    // upstream: nodeId → outputs；driven by step result
    const upstream: Record<string, any> = {};
    const skippedNodes = new Set<string>();
    /** Nodes whose tryScope.catchNodeId already fired — used so try-internal nodes that downstream skip don't re-fire */
    const handledTryScopes = new Set<string>();
    let runFailed = false;
    let runCanceled = false;
    let runTimedOut = false;
    let lastError: string | null = null;

    for (const layer of plan.layers) {
      // 整 run 超时
      if ((Date.now() - t0) / 1000 > MAX_RUN_SECONDS) {
        runTimedOut = true;
        lastError = `run exceeded ${MAX_RUN_SECONDS}s`;
        break;
      }

      // ── 信号处理: drain → cancel / pause ──
      const sigState = await this.handleSignalsBeforeLayer(runId, t0);
      if (sigState === 'canceled') { runCanceled = true; lastError = 'canceled by signal'; break; }
      if (sigState === 'timeout')  { runTimedOut = true; lastError = 'pause exceeded max wait'; break; }

      // 过滤本层：上游全部 done 或 skipped（且至少一条 edge.when 为 true）
      const ready = layer.filter((id) => {
        if (skippedNodes.has(id)) return false;
        const node = plan.byId.get(id)!;
        // 若该节点在已触发过的 catch scope 之内,跳过(不让旧路径继续走)
        if (node.tryScope && handledTryScopes.has(node.tryScope)) {
          skippedNodes.add(id);
          return false;
        }
        const parents = plan.parents.get(id) ?? [];
        if (parents.length === 0) return true;
        const incomingEdges = input.definition.edges.filter((e) => e.to === id);
        const anyEdgeActive = incomingEdges.some((e) => {
          if (skippedNodes.has(e.from)) return false;
          return evalCondition(e.when, {
            tenantId: input.tenantId,
            userId: input.triggeredBy,
            runId,
            nodeId: id,
            upstream,
            runInputs: input.inputs,
          });
        });
        if (!anyEdgeActive) {
          skippedNodes.add(id);
          return false;
        }
        return true;
      });

      // 并行执行本层
      const results = await Promise.allSettled(
        ready.map(async (id) => {
          const node = plan.byId.get(id)!;
          const r = await this.runNode(node, runId, upstream, input);
          return { id, r, node };
        }),
      );

      for (const settled of results) {
        if (settled.status === 'fulfilled') {
          const { id, r } = settled.value;
          upstream[id] = { outputs: r.outputs };
        } else {
          runFailed = true;
          lastError = (settled as PromiseRejectedResult).reason?.message ?? 'unknown executor error';
        }
      }

      // ── try_catch 路由 + fail-fast 评估 ──
      let fatalEncountered = false;
      for (const id of ready) {
        const node = plan.byId.get(id)!;
        const step = upstream[id];
        if (!step || !step.outputs || step.outputs._failed !== true) continue;

        const errObj: any = step.outputs._error ?? { code: 'internal', message: step.outputs.error ?? 'failed' };
        const tryScope = node.tryScope;

        if (tryScope) {
          // 找该 scope 的 try_catch 节点 + catchNodeId
          const allNodes: WorkflowNode[] = Array.from(plan.byId.values());
          const tryNode = allNodes.find(
            (n) => n.type === 'try_catch' && String(n.params?.scopeId ?? '') === tryScope,
          );
          const catchNodeId = tryNode?.params?.catchNodeId as string | undefined;
          if (catchNodeId && plan.byId.has(catchNodeId)) {
            // 写一份 error scope 让 catch 节点能拿到
            upstream[tryScope] = { outputs: { error: errObj, fromNodeId: id } };
            handledTryScopes.add(tryScope);
            // 重新让 catch 节点变 ready: 把它从 skippedNodes 移走(若被边-when=false 提前删)
            skippedNodes.delete(catchNodeId);
            this.logger.debug(`try_catch[${tryScope}] activated by ${id} → ${catchNodeId}`);
            continue;
          }
        }

        if (!node.continueOnError) {
          fatalEncountered = true;
          lastError = `fatal: ${node.id} → ${errObj.code}: ${errObj.message}`;
          // DLQ enqueue (best-effort)
          if (node.deadLetter) {
            await this.dlq.capture({
              tenantId: input.tenantId,
              workflowId: input.workflowId,
              runId,
              nodeId: node.id,
              nodeType: node.type,
              error: this.errFromOutput(errObj),
              attempts: step.outputs._attempts ?? 1,
              inputs: node.params,
            }).catch(() => this.logger.warn(`Could not capture dead letter for run ${runId}, node ${node.id}`));
          }
        }
      }
      if (fatalEncountered) { runFailed = true; break; }
    }

    let status: FinalStatus;
    if (runCanceled) status = 'canceled';
    else if (runTimedOut) status = 'timeout';
    else if (runFailed) status = 'failed';
    else status = 'succeeded';
    await this.markRunFinal(runId, status, upstream, lastError, t0);
    // Stream D: terminal frame closes the Gantt + flips the status pill.
    // We split into success vs failure kinds so the client doesn't have to
    // pattern-match on the status string just to colour the header.
    if (status === 'succeeded') {
      this.runEvents.emit(runId, 'run.completed', {
        durationMs: Date.now() - t0,
        status,
      });
    } else {
      this.runEvents.emit(runId, 'run.failed', {
        durationMs: Date.now() - t0,
        status,
        error: lastError,
      });
    }
    return { runId, status, outputs: upstream };
  }

  /**
   * Returns:
   *  - 'continue' — proceed to next layer
   *  - 'canceled' — abort run
   *  - 'timeout'  — paused too long, abort run
   */
  private async handleSignalsBeforeLayer(runId: string, t0: number): Promise<'continue' | 'canceled' | 'timeout'> {
    const sigs = await this.signalBus.drainUnconsumed(runId);
    let paused = false;
    for (const s of sigs) {
      if (s.kind === 'cancel') return 'canceled';
      if (s.kind === 'pause') paused = true;
      if (s.kind === 'resume') paused = false;
    }
    if (!paused) return 'continue';

    // Persist paused state + poll for resume / cancel
    await this.prisma.workflowRun
      .update({ where: { id: runId }, data: { status: 'paused', pausedAt: new Date() } })
      .catch(() => undefined);
    const pauseStart = Date.now();
    while (paused) {
      if (Date.now() - pauseStart > MAX_PAUSE_MS) return 'timeout';
      if ((Date.now() - t0) / 1000 > MAX_RUN_SECONDS) return 'timeout';
      await new Promise((r) => setTimeout(r, PAUSE_POLL_MS));
      const more = await this.signalBus.drainUnconsumed(runId);
      for (const s of more) {
        if (s.kind === 'cancel') return 'canceled';
        if (s.kind === 'resume') paused = false;
      }
    }
    await this.prisma.workflowRun
      .update({ where: { id: runId }, data: { status: 'running', pausedAt: null } })
      .catch(() => undefined);
    return 'continue';
  }

  /** 单个 node 执行,含 retry 逻辑;总 outputs 写 step_run 表 */
  private async runNode(
    node: WorkflowNode,
    runId: string,
    upstream: Record<string, any>,
    runCtx: { tenantId: string; triggeredBy: string; inputs: Record<string, any>; workflowId?: string; definition?: WorkflowDefinition },
  ): Promise<ActionResult> {
    const action = this.actions.get(node.type);
    const policy = resolvePolicy(node);
    const requestedTimeout = Number(node.timeoutSec ?? DEFAULT_NODE_TIMEOUT_SEC);
    const timeoutSec = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.min(requestedTimeout, 600) : DEFAULT_NODE_TIMEOUT_SEC;
    let attempt = 0;
    let lastErr: WorkflowError | null = null;

    while (attempt < policy.maxAttempts) {
      attempt++;
      const startedAt = new Date();
      const stepRow = await this.prisma.workflowStepRun.create({
        data: {
          runId,
          nodeId: node.id,
          nodeType: node.type,
          attempt,
          status: 'running',
          inputs: { params: node.params, upstream: Object.keys(upstream), attempt, policy: { maxAttempts: policy.maxAttempts, backoff: policy.backoff } },
          startedAt,
        },
      }).catch(() => null);

      // Stream D: per-attempt start event. We tag attempt=1 as 'node.started'
      // and attempt>1 as 'node.retrying' so the UI can render the retry chip
      // without inspecting prior events.
      this.runEvents.emit(runId, attempt === 1 ? 'node.started' : 'node.retrying', {
        stepId: stepRow?.id ?? null,
        nodeId: node.id,
        nodeType: node.type,
        attempt,
        maxAttempts: policy.maxAttempts,
        startedAt: startedAt.toISOString(),
      });

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new WorkflowError('timeout', `node timed out after ${timeoutSec}s`)), timeoutSec * 1000);

      try {
        // manual_input / noop / try_catch 直接通过
        if (node.type === 'manual_input' || node.type === 'noop' || node.type === 'try_catch') {
          const out = node.type === 'try_catch'
            ? { scopeId: String(node.params?.scopeId ?? ''), activated: false }
            : node.params;
          await this.completeStep(stepRow?.id, 'succeeded', out, null, startedAt);
          this.emitNodeCompleted(runId, node, stepRow?.id, attempt, out, startedAt);
          return { outputs: out, summary: 'noop/manual/try_catch' };
        }

        // parallel_map (unchanged from prior implementation)
        if (node.type === 'parallel_map') {
          const list = resolveTemplate(node.params.over, this.makeCtx(node, runId, upstream, runCtx, ctrl.signal));
          if (!Array.isArray(list)) throw new WorkflowError('validation', 'parallel_map.over must resolve to array');
          const subAction = node.params.action_type ? this.actions.get(node.params.action_type) : undefined;
          if (!subAction) throw new WorkflowError('validation', `parallel_map.action_type '${node.params.action_type}' unknown`);
          const subParamsTemplate = node.params.action_params ?? {};
          const outs: any[] = [];
          for (let i = 0; i < list.length && i < 50; i++) {
            const item = list[i];
            const ctx = this.makeCtx(node, runId, { ...upstream, $each: { outputs: item } }, runCtx, ctrl.signal);
            const resolved = resolveTemplate(subParamsTemplate, ctx);
            const r = await abortable(() => subAction.execute(resolved, ctx), ctrl.signal);
            outs.push(r.outputs);
          }
          const mappedOut = { count: outs.length, items: outs.slice(0, 10) };
          await this.completeStep(stepRow?.id, 'succeeded', mappedOut, null, startedAt);
          this.emitNodeCompleted(runId, node, stepRow?.id, attempt, mappedOut, startedAt);
          return { outputs: { items: outs, count: outs.length }, summary: `mapped ${outs.length} items` };
        }

        // loop_until (unchanged)
        if (node.type === 'loop_until') {
          const subAction = node.params.action_type ? this.actions.get(node.params.action_type) : undefined;
          if (!subAction) throw new WorkflowError('validation', `loop_until.action_type '${node.params.action_type}' unknown`);
          const maxIterations = Math.max(1, Math.min(Number(node.params.maxIterations ?? 5), 20));
          const condition = String(node.params.condition ?? 'true');
          const history: any[] = [];
          let last: any = null;
          let stopped: 'condition' | 'max' = 'max';
          for (let it = 0; it < maxIterations; it++) {
            const loopUpstream = { ...upstream, loop: { outputs: last, iteration: it } };
            const ctx = this.makeCtx(node, runId, loopUpstream, runCtx, ctrl.signal);
            const resolved = resolveTemplate(node.params.action_params ?? {}, ctx);
            const r = await abortable(() => subAction.execute(resolved, ctx), ctrl.signal);
            last = r.outputs;
            history.push(r.outputs);
            const stopCtx = this.makeCtx(node, runId, { ...upstream, loop: { outputs: last, iteration: it } }, runCtx, ctrl.signal);
            if (evalCondition(condition, stopCtx)) { stopped = 'condition'; break; }
          }
          const loopOut = { iterations: history.length, stopped, last };
          await this.completeStep(stepRow?.id, 'succeeded', loopOut, null, startedAt);
          this.emitNodeCompleted(runId, node, stepRow?.id, attempt, loopOut, startedAt);
          return { outputs: { iterations: history.length, stopped, last, history: history.slice(-10) }, summary: `looped ${history.length}× (${stopped})` };
        }

        if (!action) throw new WorkflowError('validation', `no action registered for type '${node.type}'`);

        const ctx = this.makeCtx(node, runId, upstream, runCtx, ctrl.signal);
        const resolvedParams = resolveTemplate(node.params, ctx);
        const result = await abortable(() => action.execute(resolvedParams, ctx), ctrl.signal);

        await this.completeStep(stepRow?.id, 'succeeded', result.outputs, null, startedAt);
        this.emitNodeCompleted(runId, node, stepRow?.id, attempt, result.outputs, startedAt);
        return result;
      } catch (raw: any) {
        clearTimeout(timer);
        const err = normalizeError(raw);
        lastErr = err;
        const decision = decideRetry(attempt, err, node);
        await this.completeStep(
          stepRow?.id,
          decision.retry ? 'retrying' : 'failed',
          { _failed: true, _error: serializeError(err), _attempts: attempt },
          err.message,
          startedAt,
        );
        // Stream D: emit the per-attempt outcome so the Gantt bar resolves
        // before any backoff sleep. The terminal 'node.failed' (after all
        // retries are exhausted) is emitted below outside the loop.
        if (decision.retry) {
          this.runEvents.emit(runId, 'node.retrying', {
            stepId: stepRow?.id ?? null,
            nodeId: node.id,
            nodeType: node.type,
            attempt,
            maxAttempts: policy.maxAttempts,
            delayMs: decision.delayMs,
            error: serializeError(err),
            durationMs: Date.now() - startedAt.getTime(),
          });
        }
        if (!decision.retry) break;
        if (decision.delayMs > 0) {
          await new Promise((r) => setTimeout(r, decision.delayMs));
        }
      } finally { clearTimeout(timer); }
    }

    // 全部 retry 失败 — write a synthetic outputs object that flags the failure
    const err = lastErr ?? new WorkflowError('internal', 'unknown failure');
    const outputs = { _failed: true, _error: serializeError(err), _attempts: attempt, error: err.message };
    // Stream D: terminal failure event after all retries are exhausted.
    this.runEvents.emit(runId, 'node.failed', {
      stepId: undefined,
      nodeId: node.id,
      nodeType: node.type,
      attempt,
      error: serializeError(err),
    });
    // The layer-level fail-fast decision owns DLQ capture. A node handled by
    // try/catch is not a dead letter, and terminal failures are captured once.
    return { outputs, summary: `failed: ${err.code}: ${err.message}` };
  }

  /**
   * Stream D helper: fan out a single `node.completed` event with an
   * input-/output-truncated snapshot so SSE subscribers can resolve a Gantt
   * bar + populate the IO drawer without an extra round trip.
   *
   * Inputs are reconstructed from node.params (the executor doesn't keep the
   * fully-resolved param map after action.execute returns); outputs are taken
   * from the action's return value or the synthetic value passed in.
   */
  private emitNodeCompleted(
    runId: string,
    node: WorkflowNode,
    stepId: string | undefined,
    attempt: number,
    outputs: any,
    startedAt: Date,
  ): void {
    const finishedAtMs = Date.now();
    const out = truncateForStream(outputs);
    const inp = truncateForStream(node.params ?? null);
    this.runEvents.emit(runId, 'node.completed', {
      stepId: stepId ?? null,
      nodeId: node.id,
      nodeType: node.type,
      attempt,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      durationMs: finishedAtMs - startedAt.getTime(),
      inputs: inp.value,
      inputsTruncated: inp.truncated,
      outputs: out.value,
      outputsTruncated: out.truncated,
    });
  }

  private errFromOutput(errObj: any): WorkflowError {
    const code = (errObj?.code ?? 'internal') as any;
    return new WorkflowError(code, String(errObj?.message ?? 'failed'), { details: errObj?.details });
  }

  private async lookupWorkflowId(runId: string): Promise<string> {
    const r = await this.prisma.workflowRun.findUnique({ where: { id: runId }, select: { workflowId: true } });
    return r?.workflowId ?? '';
  }

  private makeCtx(
    node: WorkflowNode,
    runId: string,
    upstream: Record<string, any>,
    runCtx: { tenantId: string; triggeredBy: string; inputs: Record<string, any>; definition?: WorkflowDefinition },
    signal?: AbortSignal,
  ): ActionContext {
    return {
      tenantId: runCtx.tenantId,
      userId: runCtx.triggeredBy,
      runId,
      nodeId: node.id,
      upstream,
      runInputs: runCtx.inputs,
      signal,
      modelConnectionId: runCtx.definition?.modelConnection?.connectionId,
      modelId: runCtx.definition?.modelConnection?.modelId,
      node,
      services: {
        prisma: this.prisma,
        executor: this,
        signalBus: this.signalBus,
        registry: this.actions,
        dlq: this.dlq,
      },
    };
  }

  private async completeStep(
    stepRowId: string | undefined,
    status: 'succeeded' | 'failed' | 'retrying' | 'skipped' | 'waiting' | 'canceled',
    outputs: any,
    errorMessage: string | null,
    startedAt: Date,
  ) {
    if (!stepRowId) return;
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    await this.prisma.workflowStepRun.update({
      where: { id: stepRowId },
      data: {
        status: status as any,
        outputs: outputs ?? undefined,
        errorMessage,
        finishedAt,
        durationMs,
      },
    }).catch(() => {});
  }

  private async markRunFinal(
    runId: string,
    status: FinalStatus,
    outputs: any,
    errorMessage: string | null,
    startedAtMs: number,
  ) {
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAtMs;
    await this.prisma.workflowRun.update({
      where: { id: runId },
      data: {
        status: status as any,
        outputs: outputs ?? undefined,
        errorMessage,
        finishedAt,
        durationMs,
        waitingUntil: null,
        pausedAt: null,
      },
    }).catch(() => {});
    const r = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    if (r) {
      await this.prisma.workflow.update({
        where: { id: r.workflowId },
        data: { lastRunAt: finishedAt, lastRunStatus: status as any },
      }).catch(() => {});
    }
  }
}
