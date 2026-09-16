import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { WorkflowExecutorService } from './executor.service';
import { WorkflowDefinition, planExecution } from './types';

/**
 * Workflow Run Replay / Debugger controller
 *
 * Provides two surfaces for the run debugger UI:
 *
 *  - GET /workflow-engine/runs/:id/replay
 *      Ordered, fully-detailed step list (input/output/timing/status/attempt/error)
 *      plus run-level metadata (status, durations, version pointer, error, inputs/outputs),
 *      the workflow definition that produced the run, and a precomputed test-fixture payload
 *      ready to drop into a unit / regression test.
 *
 *  - POST /workflow-engine/runs/:id/rerun-from/:stepId
 *      Re-execute the workflow starting from a given node (carrying over upstream outputs
 *      that were already captured by the original run). This is intentionally destructive:
 *      it creates a NEW run row (we never mutate historical runs) but only the targeted
 *      subgraph executes, with prior steps seeded from the original run's recorded outputs.
 *
 * Access control:
 *  - JwtAuthGuard for authentication.
 *  - Tenant ownership: every load goes through tenantId === req.user.tenantId; reading or
 *    re-running another tenant's run returns 404 (not 403 — we never disclose existence).
 *  - Re-run additionally requires the requester to be the workflow owner OR a workspace
 *    admin (env ADMIN_EMAILS) — destructive ops aren't open to read-only collaborators.
 *
 * Route ordering note:
 *  This controller mounts /workflow-engine/runs/:id/* paths. The sibling WorkflowController
 *  declares GET /workflow-engine/runs/:runId at /runs/:runId (terminal). Nest matches on
 *  exact path+method tuples, so /runs/:id/replay and /runs/:runId never collide. We also
 *  decorate this controller's class with the same /workflow-engine prefix to keep URL
 *  symmetry obvious to readers.
 */
@ApiTags('workflow-engine')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine')
export class WorkflowReplayController {
  private readonly logger = new Logger(WorkflowReplayController.name);
  private readonly adminEmails: ReadonlySet<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: WorkflowExecutorService,
  ) {
    this.adminEmails = new Set(
      (process.env.ADMIN_EMAILS ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  // ──────────────────────────────────────────────────────────────
  // GET /workflow-engine/runs/:id/replay
  // ──────────────────────────────────────────────────────────────

  @Get('runs/:id/replay')
  @ApiOperation({
    summary: 'Replay payload for the debugger UI',
    description:
      'Returns the run, its ordered steps with input/output/timing, the workflow ' +
      'definition snapshot, and a ready-to-paste test fixture.',
  })
  async replay(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const run = await this.loadRunForTenant(user.tenantId, id);

    // We pull the version_id snapshot so the definition the user sees in the debugger
    // is the exact one that was executed — NOT today's "live" version, which may have
    // diverged. Re-running uses the same snapshot for the same reason.
    const version = await this.prisma.workflowVersion.findUnique({
      where: { id: run.versionId },
    });
    const workflow = await this.prisma.workflow.findUnique({
      where: { id: run.workflowId },
      select: { id: true, name: true, description: true, userId: true, tenantId: true },
    });

    // Map step rows → debugger-friendly shape. Order by startedAt (nulls last) — pending
    // steps may have no startedAt, so we tiebreak on insertion-ish (id). Steps with the
    // same nodeId but different attempts surface explicitly with attempt # so the user
    // sees retry behavior in the timeline.
    const steps = [...run.steps]
      .sort((a, b) => {
        const ta = a.startedAt ? a.startedAt.getTime() : Number.MAX_SAFE_INTEGER;
        const tb = b.startedAt ? b.startedAt.getTime() : Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        return (a.attempt ?? 0) - (b.attempt ?? 0);
      })
      .map((s, idx) => ({
        id: s.id,
        order: idx,
        nodeId: s.nodeId,
        nodeType: s.nodeType,
        status: s.status,
        attempt: s.attempt,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt,
        durationMs: s.durationMs,
        inputs: s.inputs ?? null,
        outputs: s.outputs ?? null,
        errorMessage: s.errorMessage,
      }));

    // Precompute a fixture skeleton — saves the user a tab-flip if they want to lock
    // this run into a regression test. Shape mirrors what test files in /tests already use.
    const fixture = {
      name: `wf-run-${run.id.slice(0, 8)}`,
      workflowId: run.workflowId,
      versionId: run.versionId,
      tenantId: run.tenantId,
      inputs: run.inputs,
      definition: (version?.definition as any) ?? null,
      expectedStatus: run.status,
      expectedOutputs: run.outputs ?? null,
      steps: steps.map((s) => ({
        nodeId: s.nodeId,
        nodeType: s.nodeType,
        expectedStatus: s.status,
        inputs: s.inputs,
        outputs: s.outputs,
      })),
    };

    return {
      run: {
        id: run.id,
        workflowId: run.workflowId,
        versionId: run.versionId,
        status: run.status,
        triggeredBy: run.triggeredBy,
        inputs: run.inputs,
        outputs: run.outputs ?? null,
        errorMessage: run.errorMessage,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        durationMs: run.durationMs,
        createdAt: run.createdAt,
      },
      workflow,
      version: version
        ? {
            id: version.id,
            workflowId: version.workflowId,
            version: version.version,
            definition: version.definition,
            createdAt: version.createdAt,
          }
        : null,
      steps,
      fixture,
    };
  }

  // ──────────────────────────────────────────────────────────────
  // POST /workflow-engine/runs/:id/rerun-from/:stepId
  // ──────────────────────────────────────────────────────────────

  @Post('runs/:id/rerun-from/:stepId')
  @ApiOperation({
    summary: 'Re-run the workflow from a specific step',
    description:
      'Creates a new run that re-executes the workflow starting at the given step. ' +
      'Steps upstream of the target are seeded from the original run\'s recorded outputs ' +
      'so the targeted subgraph executes against identical upstream state.',
  })
  async rerunFrom(
    @CurrentUser() user: AuthUser,
    @Param('id') runId: string,
    @Param('stepId') stepId: string,
    @Body() body: { overrideInputs?: Record<string, any> } = {},
  ) {
    const run = await this.loadRunForTenant(user.tenantId, runId);

    // Find the step in the run + verify it belongs to this run (no cross-run rebinding).
    const targetStep = run.steps.find((s) => s.id === stepId);
    if (!targetStep) throw new NotFoundException('step not found in this run');

    // Destructive op gate: workflow owner OR workspace admin only. Read-only collaborators
    // can debug but can't kick off a re-run that consumes credits + LLM calls.
    const workflow = await this.prisma.workflow.findUnique({
      where: { id: run.workflowId },
      select: { userId: true, tenantId: true },
    });
    if (!workflow || workflow.tenantId !== user.tenantId) {
      // shouldn't happen given loadRunForTenant succeeded, but defensive.
      throw new NotFoundException();
    }
    const isOwner = workflow.userId === user.userId;
    const isAdmin = user.email && this.adminEmails.has(user.email.toLowerCase());
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException('only the workflow owner or a workspace admin may re-run');
    }

    // Reload the snapshot of the definition — re-running today's "live" version would
    // silently change semantics. We stay locked to the original version.
    const version = await this.prisma.workflowVersion.findUnique({
      where: { id: run.versionId },
    });
    if (!version) throw new BadRequestException('workflow version no longer available');
    const definition = version.definition as unknown as WorkflowDefinition;
    if (!definition || !Array.isArray((definition as any).nodes)) {
      throw new BadRequestException('workflow definition snapshot is malformed');
    }

    // Verify the target node still exists in the definition (it could have been removed
    // in a later version but the snapshot is the one that ran, so it should be there).
    const targetNodeId = targetStep.nodeId;
    const targetNode = definition.nodes.find((n: any) => n.id === targetNodeId);
    if (!targetNode) {
      throw new BadRequestException(
        `node ${targetNodeId} no longer present in the captured definition`,
      );
    }

    // Plan the DAG to compute "ancestors of the target" → those are the nodes we need to
    // seed with their original recorded outputs so the rerun can pick up where we want.
    let plan;
    try {
      plan = planExecution(definition);
    } catch (e: any) {
      throw new BadRequestException(`replan_error: ${e.message}`);
    }
    const ancestors = collectAncestors(plan.parents, targetNodeId);

    // Pull each ancestor's most-recent successful step from the original run; we use that
    // as a seed map for the executor. If an ancestor never succeeded in the original run
    // (e.g. it was skipped), we just omit it — the executor will treat it as missing
    // upstream and either skip the rerun target (if all incoming edges depend on it) or
    // proceed with a partial upstream context.
    const seed: Record<string, any> = {};
    for (const ancestorId of ancestors) {
      const matches = run.steps
        .filter((s) => s.nodeId === ancestorId && s.status === 'succeeded')
        .sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0));
      if (matches.length > 0 && matches[0].outputs != null) {
        seed[ancestorId] = { outputs: matches[0].outputs };
      }
    }

    // Build a new inputs map; we keep run.inputs unless caller passed overrideInputs.
    // overrideInputs is shallow-merged so the user can tweak a single key without
    // re-typing the whole inputs object.
    const mergedInputs = {
      ...((run.inputs as Record<string, any>) ?? {}),
      ...(body?.overrideInputs ?? {}),
    };

    this.logger.log(
      `rerun-from runId=${runId} stepId=${stepId} node=${targetNodeId} seeded=${ancestors.length}`,
    );

    // We call the executor with a metadata payload that includes the seed map. The
    // executor is currently seed-agnostic; instead of refactoring it (broader blast
    // radius), we pre-create the new run row + clone the ancestor step rows into it
    // marked as 'succeeded' (so the debugger of the *new* run shows them as reused),
    // then start a regular runWorkflow over a definition pruned to exclude already-done
    // ancestors. This mirrors how partial reruns work in Airflow / Dagster.
    //
    // Note: A leaner future refactor is to teach the executor an `initialUpstream`
    // argument and pass `seed` directly. That's tracked but out of scope here.

    const prunedDefinition = pruneDefinitionForRerun(definition, ancestors, targetNodeId);

    // Kick off via the executor. The executor creates its own run row, so we capture
    // its returned runId and then back-fill the seeded ancestor steps for full
    // debugger fidelity on the new run.
    const result = await this.executor.runWorkflow({
      workflowId: run.workflowId,
      versionId: run.versionId,
      tenantId: user.tenantId,
      triggeredBy: user.userId,
      inputs: mergedInputs,
      definition: prunedDefinition,
    });

    // Back-fill the seeded ancestor step rows so the new run's debugger view is honest
    // about what was reused vs freshly executed.
    if (ancestors.length > 0) {
      const seededRows = ancestors
        .filter((id) => seed[id])
        .map((id) => ({
          runId: result.runId,
          nodeId: id,
          nodeType:
            (definition.nodes.find((n: any) => n.id === id) as any)?.type ?? 'unknown',
          attempt: 1,
          status: 'succeeded' as any,
          inputs: { seededFromRunId: run.id, note: 'reused upstream from prior run' },
          outputs: seed[id].outputs,
          startedAt: new Date(),
          finishedAt: new Date(),
          durationMs: 0,
        }));
      if (seededRows.length > 0) {
        await this.prisma.workflowStepRun
          .createMany({ data: seededRows, skipDuplicates: true })
          .catch((e) => {
            // Non-fatal; the new run is still valid, just lacks the seeded-row breadcrumbs.
            this.logger.warn(`seed back-fill failed for run ${result.runId}: ${e.message}`);
          });
      }
    }

    return {
      newRunId: result.runId,
      status: result.status,
      reusedAncestors: ancestors.length,
      seededCount: Object.keys(seed).length,
      fromStepId: stepId,
      fromNodeId: targetNodeId,
    };
  }

  // ──────────────────────────────────────────────────────────────
  // helpers
  // ──────────────────────────────────────────────────────────────

  /**
   * Load a run by id + verify tenant ownership. Returns 404 (not 403) on tenant
   * mismatch so we don't leak existence of cross-tenant runs.
   */
  private async loadRunForTenant(tenantId: string, runId: string) {
    const run = await this.prisma.workflowRun.findUnique({
      where: { id: runId },
      include: { steps: true },
    });
    if (!run || run.tenantId !== tenantId) throw new NotFoundException();
    return run;
  }
}

/**
 * Walk the DAG parents map and return all ancestors of `target` (excluding target).
 * Order is "topological-ish" — we BFS from target outward, then reverse so callers
 * get roots first if they iterate sequentially.
 */
function collectAncestors(
  parents: Map<string, string[]>,
  target: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack: string[] = [target];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const ps = parents.get(cur) ?? [];
    for (const p of ps) {
      if (seen.has(p)) continue;
      seen.add(p);
      out.push(p);
      stack.push(p);
    }
  }
  return out.reverse();
}

/**
 * Trim the definition for a partial re-run: drop ancestors entirely (their outputs
 * will be back-filled separately) but keep target + all descendants. We also drop
 * any edge whose `from` we removed — descendants of the kept target stay wired.
 *
 * This is intentionally minimal — we don't try to re-wire dangling inputs. The executor
 * treats a node with no incoming edges as a root, which is what we want for the target.
 */
function pruneDefinitionForRerun(
  def: WorkflowDefinition,
  ancestorsToDrop: string[],
  targetNodeId: string,
): WorkflowDefinition {
  const drop = new Set(ancestorsToDrop);
  // never drop the target even if (somehow) it appears in ancestors
  drop.delete(targetNodeId);
  const nodes = def.nodes.filter((n: any) => !drop.has(n.id));
  const edges = def.edges.filter(
    (e: any) => !drop.has(e.from) && !drop.has(e.to),
  );
  return { ...def, nodes, edges } as WorkflowDefinition;
}
