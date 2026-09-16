import { Injectable, NotFoundException } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { WorkflowError } from '../retry/errors';

/**
 * call_workflow action (Stream A).
 *
 * Invokes another workflow as a sub-routine.  The parent run is paused while
 * the child runs (in-process synchronous await — fine for the same monolith;
 * for cross-process we'd switch to a polling resume).
 *
 * Inputs:
 *   workflowId:  string (required)   target workflow id (must be same tenant)
 *   inputs:      object              passed as runInputs to the child
 *   waitForCompletion?: boolean      default true; when false fire-and-forget
 *
 * Outputs:
 *   childRunId, status, outputs (child final upstream map when waited)
 *
 * Failure semantics:
 *   - If the child run ends in `failed` / `timeout` AND `waitForCompletion`
 *     is true, we raise a typed `subworkflow` error so the parent's try_catch
 *     or retry can react.
 *
 * Implementation notes:
 *   - We do NOT cross tenants.  The target workflow must belong to the
 *     caller's tenant; otherwise a typed `auth` error is raised.
 *   - The parent run id + parent node id are recorded on the child run
 *     (parentRunId / parentNodeId) for the run-tree UI.
 */
@Injectable()
export class CallWorkflowAction implements WorkflowAction {
  type = 'call_workflow' as const;
  description = '调用另一个 workflow 作为子流程;同步等待返回 outputs';
  avgDurationSec = 10;
  paramsSchema = {
    workflowId: { type: 'string', required: true, description: '目标 workflow id (同租户)' },
    inputs:     { type: 'object', description: '传给子流程的 inputs' },
    waitForCompletion: { type: 'boolean', description: '默认 true;false 则 fire-and-forget' },
    timeoutSec: { type: 'integer', description: '等待子流程超时,默认 300' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const services = ctx.services ?? {};
    const prisma = services.prisma;
    const executor = services.executor;
    if (!prisma || !executor) {
      throw new WorkflowError('internal', 'call_workflow: services unavailable (executor/prisma not wired)');
    }
    const targetId = String(params.workflowId ?? '');
    if (!targetId) throw new WorkflowError('validation', 'call_workflow.workflowId required');

    const target = await prisma.workflow.findUnique({
      where: { id: targetId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!target || target.tenantId !== ctx.tenantId) {
      throw new WorkflowError('auth', `workflow ${targetId} not visible to tenant`);
    }
    if (target.status === 'archived') {
      throw new WorkflowError('validation', `workflow ${targetId} is archived`);
    }
    // Prefer the active version; fall back to the latest published.
    const version = (await prisma.workflowVersion.findUnique({
      where: { workflowId_version: { workflowId: target.id, version: target.activeVersion } as any },
    })) ?? target.versions?.[0];
    if (!version) throw new WorkflowError('validation', `workflow ${targetId} has no version`);

    const waitForCompletion = params.waitForCompletion !== false;
    const childInputs = (params.inputs && typeof params.inputs === 'object') ? params.inputs : {};

    // Fire-and-forget path — start the run but don't await; record id only.
    if (!waitForCompletion) {
      const child = await prisma.workflowRun.create({
        data: {
          workflowId: target.id,
          versionId: version.id,
          tenantId: ctx.tenantId,
          triggeredBy: ctx.userId,
          status: 'queued',
          inputs: childInputs,
          parentRunId: ctx.runId,
          parentNodeId: ctx.nodeId,
        },
      });
      // dispatch async; intentionally not awaited.
      executor
        .runWorkflow({
          workflowId: target.id,
          versionId: version.id,
          tenantId: ctx.tenantId,
          triggeredBy: ctx.userId,
          inputs: childInputs,
          definition: version.definition,
          parentRunId: ctx.runId,
          parentNodeId: ctx.nodeId,
          existingRunId: child.id,
        })
        .catch(() => undefined);
      return {
        outputs: { childRunId: child.id, status: 'queued', mode: 'fire-and-forget' },
        summary: `dispatched child run ${child.id} (no wait)`,
      };
    }

    // Synchronous path — await the child run.
    const result = await executor.runWorkflow({
      workflowId: target.id,
      versionId: version.id,
      tenantId: ctx.tenantId,
      triggeredBy: ctx.userId,
      inputs: childInputs,
      definition: version.definition,
      parentRunId: ctx.runId,
      parentNodeId: ctx.nodeId,
    });
    if (result.status === 'failed' || result.status === 'timeout' || result.status === 'canceled') {
      throw new WorkflowError('subworkflow', `child workflow ${result.status}`, {
        details: { childRunId: result.runId, childStatus: result.status, outputs: result.outputs },
      });
    }
    return {
      outputs: { childRunId: result.runId, status: result.status, outputs: result.outputs },
      summary: `child ${result.status} (${result.runId})`,
    };
  }
}
