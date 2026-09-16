/**
 * Shared types for WorkflowAlertRule layer.
 *
 * Keep this file in sync with the Prisma enums:
 *   WorkflowAlertRuleKind / WorkflowAlertSeverity
 */

export type WorkflowAlertRuleKind =
  | 'failure_rate'
  | 'sla_breach'
  | 'dlq_growth'
  | 'dead_trigger';

export type WorkflowAlertSeverity = 'info' | 'warning' | 'critical';

/** Input shape for createRule / updateRule. */
export interface AlertRuleInput {
  name: string;
  kind: WorkflowAlertRuleKind;
  /** Scope: null = all workflows in the tenant. */
  workflowId?: string | null;
  severity?: WorkflowAlertSeverity;
  enabled?: boolean;
  /** Look-back window in minutes (5..10080) */
  windowMin?: number;
  /** Threshold (rate 0..1 for failure_rate, ms for sla_breach, count for dlq_growth, minutes for dead_trigger) */
  threshold: number;
  /** Minimum number of samples before rule may fire (avoids 1/1 = 100% false alarms) */
  minSamples?: number;
  /** Cooldown in minutes after a firing */
  cooldownMin?: number;
  /** kind-specific extras: nodeType filter, trigger kind, etc. */
  config?: Record<string, any> | null;
}

/** Result of an evaluator pass against a rule. */
export interface AlertEvaluation {
  ruleId: string;
  fired: boolean;
  reason: string;
  observedVal: number;
  threshold: number;
  windowMin: number;
  context?: Record<string, any>;
}

/** Human-readable defaults the UI uses to seed the rule-creation form. */
export const RULE_KIND_PRESETS: Array<{
  kind: WorkflowAlertRuleKind;
  label: string;
  description: string;
  /** suggested threshold for the picker */
  defaultThreshold: number;
  /** threshold unit shown beside the input */
  unit: string;
  defaultWindowMin: number;
  defaultMinSamples: number;
  defaultSeverity: WorkflowAlertSeverity;
}> = [
  {
    kind: 'failure_rate',
    label: '失败率',
    description: '当窗口内失败率超过阈值时告警 (建议 ≥10% / 1h)',
    defaultThreshold: 0.1,
    unit: '比率 (0-1)',
    defaultWindowMin: 60,
    defaultMinSamples: 10,
    defaultSeverity: 'warning',
  },
  {
    kind: 'sla_breach',
    label: 'SLA 延迟超标',
    description: '当窗口内 p95 延迟超过阈值 (ms) 时告警',
    defaultThreshold: 30_000,
    unit: '毫秒',
    defaultWindowMin: 60,
    defaultMinSamples: 5,
    defaultSeverity: 'warning',
  },
  {
    kind: 'dlq_growth',
    label: '死信增长',
    description: '当窗口内新增死信条数超过阈值时告警',
    defaultThreshold: 5,
    unit: '条',
    defaultWindowMin: 60,
    defaultMinSamples: 1,
    defaultSeverity: 'critical',
  },
  {
    kind: 'dead_trigger',
    label: '触发器死寂',
    description: '当 cron/webhook 触发器在指定窗口内一次都没有触发时告警',
    defaultThreshold: 1440,
    unit: '分钟',
    defaultWindowMin: 1440,
    defaultMinSamples: 0,
    defaultSeverity: 'warning',
  },
];

/** Map a kind+observed value to a human-friendly message. */
export function describeFiring(
  kind: WorkflowAlertRuleKind,
  observedVal: number,
  threshold: number,
  windowMin: number,
): string {
  switch (kind) {
    case 'failure_rate': {
      const pct = (observedVal * 100).toFixed(1);
      const thr = (threshold * 100).toFixed(1);
      return `失败率 ${pct}% (阈值 ${thr}%) — 最近 ${windowMin} 分钟`;
    }
    case 'sla_breach': {
      return `p95 延迟 ${Math.round(observedVal)}ms (阈值 ${Math.round(threshold)}ms) — 最近 ${windowMin} 分钟`;
    }
    case 'dlq_growth': {
      return `死信新增 ${Math.round(observedVal)} 条 (阈值 ${Math.round(threshold)} 条) — 最近 ${windowMin} 分钟`;
    }
    case 'dead_trigger': {
      return `触发器静默 ${Math.round(observedVal)} 分钟未触发 (阈值 ${Math.round(threshold)} 分钟)`;
    }
  }
}
