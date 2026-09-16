import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { WorkflowAlertRuleService } from './alert-rule.service';

/**
 * WorkflowAlertEvaluator —— scheduled job that walks every enabled alert rule
 * and evaluates it. Firings emit a Notification (in-app + SSE) and are recorded
 * in WorkflowAlertFiring.
 *
 * Design notes
 *   - Runs every 5 minutes; finer cadence is overkill (alerts have a window of
 *     minutes/hours and cooldowns of >=60 min).
 *   - A `busy` guard prevents overlap when a sweep is slow (large tenants).
 *   - We deliberately swallow errors: alerting failure is non-fatal — the next
 *     tick retries.
 */
@Injectable()
export class WorkflowAlertEvaluatorCron {
  private readonly logger = new Logger(WorkflowAlertEvaluatorCron.name);
  private busy = false;

  constructor(private readonly rules: WorkflowAlertRuleService) {}

  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'workflow_alert_evaluator' })
  async tick() {
    if (this.busy) {
      this.logger.warn('alert evaluator skipped: previous tick still running');
      return;
    }
    this.busy = true;
    try {
      const t0 = Date.now();
      const r = await this.rules.evaluateAllEnabled();
      const dur = Date.now() - t0;
      if (r.fired > 0 || r.errors > 0) {
        this.logger.log(
          `alert sweep: evaluated=${r.evaluated} fired=${r.fired} errors=${r.errors} in ${dur}ms`,
        );
      }
    } catch (e: any) {
      this.logger.error(`alert evaluator error: ${e?.message ?? e}`);
    } finally {
      this.busy = false;
    }
  }
}
