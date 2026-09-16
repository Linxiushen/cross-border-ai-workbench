import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import type { WorkflowError } from './errors';

/**
 * Dead-letter queue (Stream A).
 *
 * When a node exhausts its retry policy AND has `deadLetter: true` OR the run
 * itself is about to fail-fast, we capture the failure here so an operator can:
 *
 *   1. Triage in a separate UI (no time pressure)
 *   2. Replay (creates a brand-new WorkflowRun seeded with the original inputs)
 *   3. Discard (acknowledge / no replay needed)
 *
 * Idempotent on `(runId, nodeId)` — only the FIRST failure per node lands.
 * Tenant-scoped on every read/write.
 */
@Injectable()
export class WorkflowDlqService {
  private readonly logger = new Logger(WorkflowDlqService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Add a failure to the DLQ. Idempotent — second call on same (runId,nodeId) no-ops. */
  async capture(input: {
    tenantId: string;
    workflowId: string;
    runId: string;
    nodeId: string;
    nodeType: string;
    error: WorkflowError;
    attempts: number;
    inputs?: any;
  }) {
    try {
      const row = await this.prisma.workflowDeadLetter.upsert({
        where: { runId_nodeId: { runId: input.runId, nodeId: input.nodeId } as any },
        create: {
          tenantId: input.tenantId,
          workflowId: input.workflowId,
          runId: input.runId,
          nodeId: input.nodeId,
          nodeType: input.nodeType,
          errorCode: input.error.code,
          errorClass: input.error.name,
          errorMessage: input.error.message.slice(0, 4000),
          attempts: input.attempts,
          inputs: input.inputs ?? undefined,
        },
        update: {}, // idempotent
      });
      this.logger.warn(
        `DLQ capture run=${input.runId} node=${input.nodeId} code=${input.error.code} attempts=${input.attempts}`,
      );
      return row;
    } catch (e: any) {
      this.logger.error(`DLQ capture failed: ${e?.message ?? e}`);
      return null;
    }
  }

  async list(tenantId: string, opts: { status?: string; workflowId?: string; limit?: number } = {}) {
    return this.prisma.workflowDeadLetter.findMany({
      where: {
        tenantId,
        status: (opts.status as any) ?? 'open',
        workflowId: opts.workflowId,
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(opts.limit ?? 50, 1), 200),
    });
  }

  async get(tenantId: string, id: string) {
    const row = await this.prisma.workflowDeadLetter.findUnique({
      where: { id },
      include: { run: true, workflow: true },
    });
    if (!row || row.tenantId !== tenantId) throw new NotFoundException();
    return row;
  }

  async resolve(tenantId: string, id: string) {
    const row = await this.get(tenantId, id);
    return this.prisma.workflowDeadLetter.update({
      where: { id: row.id },
      data: { status: 'resolved', resolvedAt: new Date() },
    });
  }

  async discard(tenantId: string, id: string) {
    const row = await this.get(tenantId, id);
    return this.prisma.workflowDeadLetter.update({
      where: { id: row.id },
      data: { status: 'discarded', resolvedAt: new Date() },
    });
  }

  /** Mark a DLQ entry as being replayed; the caller will trigger a new run. */
  async markReplaying(tenantId: string, id: string, replayRunId: string) {
    const row = await this.get(tenantId, id);
    return this.prisma.workflowDeadLetter.update({
      where: { id: row.id },
      data: { status: 'replaying', replayRunId },
    });
  }

  async stats(tenantId: string) {
    const grouped = await this.prisma.workflowDeadLetter.groupBy({
      by: ['status'],
      where: { tenantId },
      _count: true,
    });
    const out: Record<string, number> = { open: 0, replaying: 0, resolved: 0, discarded: 0 };
    for (const g of grouped) out[g.status] = g._count;
    return out;
  }
}
