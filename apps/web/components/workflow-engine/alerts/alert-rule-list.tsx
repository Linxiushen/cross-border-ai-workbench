'use client';

import { useEffect, useState } from 'react';
import type { WfAlertRule, WfAlertFiring, WfAlertSeverity } from '@/lib/api-ext';
import { workflowEngineApi } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { cn } from '@/lib/cn';

/**
 * Display + manage existing alert rules:
 *  - toggle enabled/disabled
 *  - delete
 *  - peek recent firings
 *
 * Tightly paired with AlertRuleForm — the parent page is responsible for
 * orchestration (open form, refresh on save).
 */
export function AlertRuleList({
  rules,
  workflowId,
  onEdit,
  onRefresh,
}: {
  rules: WfAlertRule[];
  workflowId?: string | null;
  onEdit: (rule: WfAlertRule) => void;
  onRefresh: () => void;
}) {
  if (rules.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-ink-200 bg-cream-50 p-6 text-center text-sm text-ink-500">
        尚无告警规则 — 新建一条规则,系统会在指标越线时自动通知你
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {rules.map((r) => (
        <AlertRuleRow key={r.id} rule={r} onEdit={onEdit} onChanged={onRefresh} />
      ))}
    </div>
  );
}

function AlertRuleRow({
  rule,
  onEdit,
  onChanged,
}: {
  rule: WfAlertRule;
  onEdit: (r: WfAlertRule) => void;
  onChanged: () => void;
}) {
  const [showFirings, setShowFirings] = useState(false);
  const [firings, setFirings] = useState<WfAlertFiring[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!showFirings) return;
    setLoading(true);
    workflowEngineApi.alertRules
      .firings({ ruleId: rule.id, limit: 20 })
      .then((rows) => setFirings(rows))
      .catch(() => setFirings([]))
      .finally(() => setLoading(false));
  }, [showFirings, rule.id]);

  const toggle = async () => {
    try {
      await workflowEngineApi.alertRules.toggle(rule.id, !rule.enabled);
      onChanged();
    } catch (e: any) {
      toast.error(friendlyError(e));
    }
  };
  const remove = async () => {
    if (!confirm(`删除告警规则 "${rule.name}"?`)) return;
    try {
      await workflowEngineApi.alertRules.remove(rule.id);
      onChanged();
    } catch (e: any) {
      toast.error(friendlyError(e));
    }
  };

  return (
    <div className="rounded-xl border border-ink-100 bg-white">
      <div className="p-4 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-ink-900">{rule.name}</span>
            <SeverityBadge severity={rule.severity} />
            <KindBadge kind={rule.kind} />
            {!rule.enabled && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-ink-100 text-ink-500">已暂停</span>
            )}
            {rule.workflowId == null && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-cream-200 text-ink-600">租户级</span>
            )}
          </div>
          <div className="text-xs text-ink-500 mt-1">
            阈值 {fmtThreshold(rule)} · 窗口 {rule.windowMin}m · 冷却 {rule.cooldownMin}m · 最小样本 {rule.minSamples}
          </div>
          <div className="text-[11px] text-ink-400 mt-0.5">
            最近评估: {rule.lastEvalAt ? rel(rule.lastEvalAt) : '从未'}
            {' · '}最近触发: {rule.lastFiredAt ? rel(rule.lastFiredAt) : '从未'}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setShowFirings((s) => !s)}
            className="text-xs border border-ink-200 px-2 py-1 rounded hover:bg-cream-50"
          >
            {showFirings ? '收起历史' : '查看历史'}
          </button>
          <button
            onClick={() => onEdit(rule)}
            className="text-xs border border-ink-200 px-2 py-1 rounded hover:bg-cream-50"
          >
            编辑
          </button>
          <button
            onClick={toggle}
            className={cn(
              'text-xs border px-2 py-1 rounded',
              rule.enabled ? 'border-ink-200 text-ink-700 hover:bg-cream-50' : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50',
            )}
          >
            {rule.enabled ? '暂停' : '启用'}
          </button>
          <button
            onClick={remove}
            className="text-xs border border-red-200 text-red-600 px-2 py-1 rounded hover:bg-red-50"
          >
            删除
          </button>
        </div>
      </div>

      {showFirings && (
        <div className="border-t border-ink-100 px-4 py-3 bg-cream-50/50">
          {loading ? (
            <div className="text-xs text-ink-400">加载中…</div>
          ) : firings.length === 0 ? (
            <div className="text-xs text-ink-400">无触发记录</div>
          ) : (
            <ul className="space-y-1.5">
              {firings.map((f) => (
                <li key={f.id} className="text-xs flex items-start gap-2">
                  <SeverityBadge severity={f.severity} />
                  <span className="text-ink-700">{f.message}</span>
                  <span className="ml-auto text-ink-400 shrink-0">{rel(f.firedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function SeverityBadge({ severity }: { severity: WfAlertSeverity }) {
  const map: Record<WfAlertSeverity, string> = {
    info: 'bg-sky-100 text-sky-700',
    warning: 'bg-amber-100 text-amber-700',
    critical: 'bg-red-100 text-red-700',
  };
  return (
    <span className={cn('text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase', map[severity])}>
      {severity}
    </span>
  );
}

function KindBadge({ kind }: { kind: WfAlertRule['kind'] }) {
  const label: Record<WfAlertRule['kind'], string> = {
    failure_rate: '失败率',
    sla_breach: 'SLA',
    dlq_growth: '死信',
    dead_trigger: '触发器死寂',
  };
  return (
    <span className="text-[10px] px-1.5 py-0.5 rounded bg-cream-100 text-ink-600">{label[kind]}</span>
  );
}

function fmtThreshold(r: WfAlertRule): string {
  switch (r.kind) {
    case 'failure_rate': return `${(r.threshold * 100).toFixed(1)}%`;
    case 'sla_breach':   return `${Math.round(r.threshold)}ms`;
    case 'dlq_growth':   return `${Math.round(r.threshold)} 条`;
    case 'dead_trigger': return `${Math.round(r.threshold)}m`;
  }
}

function rel(iso: string): string {
  const t = new Date(iso).getTime();
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return `${s}s 前`;
  if (s < 3600) return `${Math.floor(s / 60)}m 前`;
  if (s < 86400) return `${Math.floor(s / 3600)}h 前`;
  return `${Math.floor(s / 86400)}d 前`;
}
