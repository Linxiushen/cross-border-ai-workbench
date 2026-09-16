import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import { NotificationService } from '../../notification/notification.service';
import { WorkflowAnalyticsService } from '../analytics/analytics.service';
import {
  AlertEvaluation,
  AlertRuleInput,
  WorkflowAlertRuleKind,
  WorkflowAlertSeverity,
  describeFiring,
  RULE_KIND_PRESETS,
} from './alert-rule.types';

/**
 * WorkflowAlertRuleService
 *
 * CRUD over WorkflowAlertRule + an `evaluate()` entry point used by both
 * alert-evaluator.cron.ts (scheduled) and the alert form's "evaluate now"
 * button (manual, to validate a rule before saving).
 *
 * Firing emits an in-app Notification via NotificationService (kind='workflow')
 * and records the firing in WorkflowAlertFiring for history.
 *
 * Every query is tenant-scoped.
 */
@Injectable()
export class WorkflowAlertRuleService {
  private readonly logger = new Logger(WorkflowAlertRuleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly analytics: WorkflowAnalyticsService,
  ) {}

  /**
   * Lazy typed accessors — cast through `any` so the file compiles even when
   * the locally-generated Prisma client predates this migration (e.g. another
   * stream's schema change is blocking `prisma generate`). The runtime model
   * is identical to the schema in this file.
   */
  private get _rule() { return (this.prisma as any).workflowAlertRule; }
  private get _firing() { return (this.prisma as any).workflowAlertFiring; }

  // ─── CRUD ────────────────────────────────────────────────

  async list(tenantId: string, workflowId?: string | null) {
    const where: any = { tenantId };
    if (workflowId) where.workflowId = workflowId;
    const rows = await this._rule.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return rows;
  }

  async get(tenantId: string, id: string) {
    const r = await this._rule.findUnique({ where: { id } });
    if (!r || r.tenantId !== tenantId) throw new NotFoundException('alert rule not found');
    return r;
  }

  async create(tenantId: string, userId: string, input: AlertRuleInput) {
    this.validate(input);
    if (input.workflowId) await this.assertWorkflowOwnership(tenantId, input.workflowId);
    return this._rule.create({
      data: {
        tenantId,
        workflowId: input.workflowId ?? null,
        name: input.name.trim(),
        kind: input.kind as any,
        severity: (input.severity ?? 'warning') as any,
        enabled: input.enabled ?? true,
        windowMin: clampInt(input.windowMin ?? 60, 5, 10080),
        threshold: input.threshold,
        minSamples: clampInt(input.minSamples ?? 5, 0, 10000),
        cooldownMin: clampInt(input.cooldownMin ?? 60, 0, 10080),
        config: (input.config ?? {}) as any,
        createdBy: userId,
      },
    });
  }

  async update(tenantId: string, id: string, input: Partial<AlertRuleInput>) {
    await this.get(tenantId, id);
    if (input.kind || input.threshold !== undefined) this.validate(input as AlertRuleInput);
    if (input.workflowId) await this.assertWorkflowOwnership(tenantId, input.workflowId);
    return this._rule.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.kind !== undefined ? { kind: input.kind as any } : {}),
        ...(input.severity !== undefined ? { severity: input.severity as any } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.windowMin !== undefined ? { windowMin: clampInt(input.windowMin, 5, 10080) } : {}),
        ...(input.threshold !== undefined ? { threshold: input.threshold } : {}),
        ...(input.minSamples !== undefined ? { minSamples: clampInt(input.minSamples, 0, 10000) } : {}),
        ...(input.cooldownMin !== undefined ? { cooldownMin: clampInt(input.cooldownMin, 0, 10080) } : {}),
        ...(input.config !== undefined ? { config: (input.config ?? {}) as any } : {}),
        ...(input.workflowId !== undefined ? { workflowId: input.workflowId } : {}),
      },
    });
  }

  async remove(tenantId: string, id: string) {
    await this.get(tenantId, id);
    await this._rule.delete({ where: { id } });
    return { deleted: true };
  }

  async toggle(tenantId: string, id: string, enabled: boolean) {
    await this.get(tenantId, id);
    return this._rule.update({ where: { id }, data: { enabled } });
  }

  // ─── History ─────────────────────────────────────────────

  async listFirings(tenantId: string, opts: { ruleId?: string; workflowId?: string; limit?: number } = {}) {
    const where: any = { tenantId };
    if (opts.ruleId) where.ruleId = opts.ruleId;
    if (opts.workflowId) where.workflowId = opts.workflowId;
    const rows = await this._firing.findMany({
      where,
      orderBy: { firedAt: 'desc' },
      take: Math.min(opts.limit ?? 50, 200),
    });
    return rows;
  }

  // ─── Evaluation ─────────────────────────────────────────

  /**
   * Evaluate a single rule. Returns whether it fires. If `commit=true` AND the
   * rule fires AND the cooldown has elapsed, this method also persists a firing
   * row, emits a notification, and updates rule.lastFiredAt.
   *
   * The evaluator cron calls this with commit=true for every enabled rule.
   * The alert form's "evaluate now" button calls with commit=false.
   */
  async evaluate(
    tenantId: string,
    ruleId: string,
    opts: { commit?: boolean } = {},
  ): Promise<AlertEvaluation> {
    const rule = await this.get(tenantId, ruleId);
    const eval_ = await this.evaluateInternal(rule);

    // Always mark last_eval_at so the UI can show "evaluated 2m ago".
    if (opts.commit) {
      await this._rule.update({
        where: { id: rule.id },
        data: { lastEvalAt: new Date() },
      }).catch(() => {/* non-fatal */});
    }

    if (eval_.fired && opts.commit) {
      // Cooldown check
      const cooldownMs = rule.cooldownMin * 60_000;
      if (rule.lastFiredAt && Date.now() - rule.lastFiredAt.getTime() < cooldownMs) {
        return { ...eval_, fired: false, reason: 'cooldown' };
      }
      await this.commitFiring(rule, eval_);
    }
    return eval_;
  }

  /**
   * Iterate all enabled rules for the tenant (or all tenants when tenantId is
   * undefined) and evaluate. Used by the cron.
   */
  async evaluateAllEnabled(tenantId?: string): Promise<{
    evaluated: number;
    fired: number;
    errors: number;
  }> {
    const where: any = { enabled: true };
    if (tenantId) where.tenantId = tenantId;
    const rules = await this._rule.findMany({
      where,
      orderBy: { updatedAt: 'asc' },
      take: 500,
    });
    let evaluated = 0;
    let fired = 0;
    let errors = 0;
    for (const r of rules) {
      try {
        const result = await this.evaluate(r.tenantId, r.id, { commit: true });
        evaluated += 1;
        if (result.fired) fired += 1;
      } catch (e: any) {
        errors += 1;
        this.logger.warn(`evaluate rule ${r.id} failed: ${e?.message ?? e}`);
      }
    }
    return { evaluated, fired, errors };
  }

  // ─── Internals ──────────────────────────────────────────

  private async evaluateInternal(rule: {
    id: string;
    tenantId: string;
    workflowId: string | null;
    kind: any;
    windowMin: number;
    threshold: number;
    minSamples: number;
    config: any;
  }): Promise<AlertEvaluation> {
    const kind = rule.kind as WorkflowAlertRuleKind;
    const base = {
      ruleId: rule.id,
      threshold: rule.threshold,
      windowMin: rule.windowMin,
    };

    switch (kind) {
      case 'failure_rate': {
        const agg = await this.analytics.ruleAggregate(rule.tenantId, rule.workflowId, rule.windowMin);
        if (agg.total < rule.minSamples) {
          return { ...base, fired: false, reason: 'insufficient_samples', observedVal: agg.failureRate, context: { total: agg.total } };
        }
        const fired = agg.failureRate > rule.threshold;
        return {
          ...base,
          fired,
          reason: fired ? 'failure_rate_exceeded' : 'within_threshold',
          observedVal: Number(agg.failureRate.toFixed(4)),
          context: { total: agg.total, failed: agg.failed },
        };
      }
      case 'sla_breach': {
        const agg = await this.analytics.ruleAggregate(rule.tenantId, rule.workflowId, rule.windowMin);
        if (agg.total < rule.minSamples) {
          return { ...base, fired: false, reason: 'insufficient_samples', observedVal: agg.p95Ms, context: { total: agg.total } };
        }
        const fired = agg.p95Ms > rule.threshold;
        return {
          ...base,
          fired,
          reason: fired ? 'p95_breach' : 'within_threshold',
          observedVal: Math.round(agg.p95Ms),
          context: { p50Ms: Math.round(agg.p50Ms), p99Ms: Math.round(agg.p99Ms), total: agg.total },
        };
      }
      case 'dlq_growth': {
        const since = new Date(Date.now() - rule.windowMin * 60_000);
        const dl = (this.prisma as any).workflowDeadLetter;
        if (!dl) return { ...base, fired: false, reason: 'dlq_table_unavailable', observedVal: 0 };
        const count = await dl.count({
          where: {
            tenantId: rule.tenantId,
            ...(rule.workflowId ? { workflowId: rule.workflowId } : {}),
            createdAt: { gte: since },
          },
        });
        const fired = count > rule.threshold;
        return {
          ...base,
          fired,
          reason: fired ? 'dlq_growth_exceeded' : 'within_threshold',
          observedVal: count,
          context: { since: since.toISOString() },
        };
      }
      case 'dead_trigger': {
        // dead_trigger fires when the configured trigger has not fired in `threshold` minutes.
        // - if rule.workflowId is set, restrict to its triggers; else fall back to no-op (we don't
        //   support tenant-wide trigger silence — each rule should be workflow-scoped).
        if (!rule.workflowId) {
          return { ...base, fired: false, reason: 'tenant_scope_unsupported', observedVal: 0 };
        }
        const kindFilter = (rule.config as any)?.triggerKind as string | undefined;
        const where: any = { workflowId: rule.workflowId, enabled: true };
        if (kindFilter) where.kind = kindFilter;
        const triggers = await this.prisma.workflowTrigger.findMany({
          where,
          select: { id: true, kind: true, lastFireAt: true, createdAt: true },
        });
        if (triggers.length === 0) {
          return { ...base, fired: false, reason: 'no_triggers', observedVal: 0 };
        }
        const now = Date.now();
        // age in minutes since the most-recent fire of any matching trigger
        let mostRecent = 0;
        for (const t of triggers) {
          const ref = (t.lastFireAt ?? t.createdAt).getTime();
          const age = (now - ref) / 60_000;
          if (mostRecent === 0 || age < mostRecent) mostRecent = age;
        }
        const fired = mostRecent > rule.threshold;
        return {
          ...base,
          fired,
          reason: fired ? 'trigger_silent' : 'within_threshold',
          observedVal: Math.round(mostRecent),
          context: { triggers: triggers.length },
        };
      }
    }
    return { ...base, fired: false, reason: 'unknown_kind', observedVal: 0 };
  }

  private async commitFiring(
    rule: {
      id: string;
      tenantId: string;
      workflowId: string | null;
      name: string;
      kind: any;
      severity: any;
      windowMin: number;
      threshold: number;
    },
    eval_: AlertEvaluation,
  ) {
    const message = describeFiring(
      rule.kind as WorkflowAlertRuleKind,
      eval_.observedVal,
      rule.threshold,
      rule.windowMin,
    );
    const severity = rule.severity as WorkflowAlertSeverity;
    const title = `[${severity.toUpperCase()}] ${rule.name}`;

    // 1) Notification → in-app bell + SSE bus
    let notificationId: string | null = null;
    try {
      const noti = await this.notifications.push({
        tenantId: rule.tenantId,
        kind: 'workflow',
        title,
        body: message,
        actionUrl: rule.workflowId ? `/workflow-engine/${rule.workflowId}/analytics` : '/workflow-engine',
      });
      notificationId = noti?.id ?? null;
    } catch (e: any) {
      this.logger.warn(`notification push failed for rule ${rule.id}: ${e?.message ?? e}`);
    }

    // 2) Firing row
    try {
      await this._firing.create({
        data: {
          ruleId: rule.id,
          tenantId: rule.tenantId,
          workflowId: rule.workflowId,
          severity: severity as any,
          message,
          observedVal: eval_.observedVal,
          threshold: rule.threshold,
          windowMin: rule.windowMin,
          context: (eval_.context ?? {}) as any,
          notificationId,
        },
      });
    } catch (e: any) {
      this.logger.warn(`firing persist failed for rule ${rule.id}: ${e?.message ?? e}`);
    }

    // 3) Update last_fired_at
    await this._rule.update({
      where: { id: rule.id },
      data: { lastFiredAt: new Date() },
    }).catch(() => {/* non-fatal */});
  }

  private validate(input: AlertRuleInput) {
    if (!input.name?.trim()) throw new BadRequestException('name required');
    if (!input.kind) throw new BadRequestException('kind required');
    if (typeof input.threshold !== 'number' || !Number.isFinite(input.threshold)) {
      throw new BadRequestException('threshold must be a finite number');
    }
    if (input.kind === 'failure_rate' && (input.threshold < 0 || input.threshold > 1)) {
      throw new BadRequestException('failure_rate threshold must be between 0 and 1');
    }
    if (input.kind === 'dead_trigger' && input.threshold < 1) {
      throw new BadRequestException('dead_trigger threshold (minutes) must be >= 1');
    }
  }

  private async assertWorkflowOwnership(tenantId: string, workflowId: string) {
    const wf = await this.prisma.workflow.findUnique({
      where: { id: workflowId },
      select: { tenantId: true },
    });
    if (!wf || wf.tenantId !== tenantId) throw new NotFoundException('workflow not found');
  }

  /** Constants exposed to the controller / UI. */
  presets() { return RULE_KIND_PRESETS; }
}

function clampInt(v: number | undefined, lo: number, hi: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}
