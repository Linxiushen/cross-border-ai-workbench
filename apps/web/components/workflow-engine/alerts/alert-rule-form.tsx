'use client';

import { useEffect, useMemo, useState } from 'react';
import { workflowEngineApi, type WfAlertRule, type WfAlertRuleInput, type WfAlertRulePreset, type WfAlertSeverity, type WfAlertRuleKind } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { cn } from '@/lib/cn';

/**
 * Form for creating or editing a WorkflowAlertRule.
 *
 * - Loads presets from the API to seed defaults per kind.
 * - "立即评估" button calls /:id/evaluate (no commit) so the user can verify the
 *   condition before saving / enabling.
 * - All edits are local state; submit POST/PUTs, then calls onSaved.
 */
export function AlertRuleForm({
  initial,
  workflowId,
  onSaved,
  onCancel,
}: {
  /** Existing rule (edit) or null (create) */
  initial: WfAlertRule | null;
  /** When the form is opened from a workflow's alert page we scope new rules to that workflow. */
  workflowId?: string | null;
  onSaved: (rule: WfAlertRule) => void;
  onCancel: () => void;
}) {
  const [presets, setPresets] = useState<WfAlertRulePreset[]>([]);
  const [draft, setDraft] = useState<WfAlertRuleInput>(() => initialDraft(initial, workflowId));
  const [saving, setSaving] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [evalResult, setEvalResult] = useState<{ fired: boolean; observedVal: number; reason: string } | null>(null);

  useEffect(() => {
    workflowEngineApi.alertRules.presets().then(setPresets).catch(() => setPresets([]));
  }, []);

  const preset = useMemo(
    () => presets.find((p) => p.kind === draft.kind) ?? null,
    [presets, draft.kind],
  );

  const onKindChange = (k: WfAlertRuleKind) => {
    const p = presets.find((x) => x.kind === k);
    setDraft((d) => ({
      ...d,
      kind: k,
      threshold: p?.defaultThreshold ?? d.threshold,
      windowMin: p?.defaultWindowMin ?? d.windowMin,
      minSamples: p?.defaultMinSamples ?? d.minSamples,
      severity: p?.defaultSeverity ?? d.severity,
    }));
    setEvalResult(null);
  };

  const submit = async () => {
    if (!draft.name.trim()) { toast.error('请填写规则名'); return; }
    setSaving(true);
    try {
      const saved = initial
        ? await workflowEngineApi.alertRules.update(initial.id, draft)
        : await workflowEngineApi.alertRules.create(draft);
      toast.success(initial ? '已更新告警规则' : '已创建告警规则');
      onSaved(saved);
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally {
      setSaving(false);
    }
  };

  const evaluateNow = async () => {
    if (!initial) { toast.error('请先保存规则,再评估'); return; }
    setEvaluating(true);
    setEvalResult(null);
    try {
      const r = await workflowEngineApi.alertRules.evaluate(initial.id);
      setEvalResult({ fired: r.fired, observedVal: r.observedVal, reason: r.reason });
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="rounded-xl border border-ink-100 bg-white p-5">
      <h2 className="text-base font-semibold text-ink-900 mb-3">
        {initial ? '编辑告警规则' : '新建告警规则'}
      </h2>
      <div className="grid grid-cols-2 gap-4">
        <Field label="规则名" required>
          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="例如: PPC 自动驾驶失败率超 10%"
            className="w-full border border-ink-200 rounded px-3 py-2 text-sm"
          />
        </Field>
        <Field label="类型">
          <select
            value={draft.kind}
            onChange={(e) => onKindChange(e.target.value as WfAlertRuleKind)}
            className="w-full border border-ink-200 rounded px-3 py-2 text-sm bg-white"
          >
            <option value="failure_rate">失败率</option>
            <option value="sla_breach">SLA 延迟超标</option>
            <option value="dlq_growth">死信增长</option>
            <option value="dead_trigger">触发器死寂</option>
          </select>
          {preset && <p className="text-[11px] text-ink-500 mt-1">{preset.description}</p>}
        </Field>
        <Field label="严重程度">
          <SeverityPicker
            value={draft.severity ?? 'warning'}
            onChange={(v) => setDraft({ ...draft, severity: v })}
          />
        </Field>
        <Field label={`阈值 (${preset?.unit ?? ''})`} required>
          <input
            type="number"
            step="any"
            value={draft.threshold}
            onChange={(e) => setDraft({ ...draft, threshold: Number(e.target.value) })}
            className="w-full border border-ink-200 rounded px-3 py-2 text-sm"
          />
        </Field>
        <Field label="窗口 (分钟)">
          <input
            type="number"
            min={5}
            max={10080}
            value={draft.windowMin}
            onChange={(e) => setDraft({ ...draft, windowMin: Number(e.target.value) })}
            className="w-full border border-ink-200 rounded px-3 py-2 text-sm"
          />
        </Field>
        <Field label="冷却 (分钟)">
          <input
            type="number"
            min={0}
            max={10080}
            value={draft.cooldownMin}
            onChange={(e) => setDraft({ ...draft, cooldownMin: Number(e.target.value) })}
            className="w-full border border-ink-200 rounded px-3 py-2 text-sm"
          />
        </Field>
        <Field label="最小样本数">
          <input
            type="number"
            min={0}
            value={draft.minSamples}
            onChange={(e) => setDraft({ ...draft, minSamples: Number(e.target.value) })}
            className="w-full border border-ink-200 rounded px-3 py-2 text-sm"
          />
          <p className="text-[11px] text-ink-500 mt-1">少于此样本数时,本次评估不触发 (防止 1/1 = 100% 误报)</p>
        </Field>
        <Field label="启用">
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.enabled ?? true}
              onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            />
            评估器会按此规则定期检查
          </label>
        </Field>
      </div>

      {evalResult && (
        <div
          className={cn(
            'mt-4 rounded-lg px-3 py-2 text-sm',
            evalResult.fired ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700',
          )}
        >
          <strong>{evalResult.fired ? '✕ 当前会触发' : '✓ 当前不会触发'}</strong>
          <span className="ml-2">观察值 = {fmtObserved(draft.kind, evalResult.observedVal)}</span>
          <span className="ml-2 text-ink-500">原因: {evalResult.reason}</span>
        </div>
      )}

      <div className="flex items-center justify-between mt-5">
        <div className="text-[11px] text-ink-500">
          {workflowId
            ? <>仅作用于此工作流</>
            : draft.workflowId
              ? <>作用域: 单个工作流</>
              : <>作用域: 整个租户</>}
        </div>
        <div className="flex items-center gap-2">
          {initial && (
            <button
              onClick={evaluateNow}
              disabled={evaluating}
              className="text-sm border border-ink-200 px-3 py-2 rounded hover:bg-cream-50 disabled:opacity-50"
            >
              {evaluating ? '评估中…' : '立即评估'}
            </button>
          )}
          <button
            onClick={onCancel}
            className="text-sm border border-ink-200 px-3 py-2 rounded hover:bg-cream-50"
          >
            取消
          </button>
          <button
            onClick={submit}
            disabled={saving}
            className="bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50"
          >
            {saving ? '保存中…' : initial ? '保存' : '创建'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="text-sm font-medium text-ink-700">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <div className="mt-1">{children}</div>
    </div>
  );
}

function SeverityPicker({
  value,
  onChange,
}: {
  value: WfAlertSeverity;
  onChange: (v: WfAlertSeverity) => void;
}) {
  const opts: Array<{ k: WfAlertSeverity; label: string; cls: string }> = [
    { k: 'info', label: 'INFO', cls: 'bg-sky-100 text-sky-700' },
    { k: 'warning', label: 'WARN', cls: 'bg-amber-100 text-amber-700' },
    { k: 'critical', label: 'CRIT', cls: 'bg-red-100 text-red-700' },
  ];
  return (
    <div className="flex gap-1">
      {opts.map((o) => (
        <button
          key={o.k}
          type="button"
          onClick={() => onChange(o.k)}
          className={cn(
            'px-3 py-1 rounded text-xs border',
            value === o.k ? `${o.cls} border-current font-semibold` : 'bg-white text-ink-500 border-ink-200',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function initialDraft(initial: WfAlertRule | null, workflowId?: string | null): WfAlertRuleInput {
  if (initial) {
    return {
      name: initial.name,
      kind: initial.kind,
      workflowId: initial.workflowId,
      severity: initial.severity,
      enabled: initial.enabled,
      windowMin: initial.windowMin,
      threshold: initial.threshold,
      minSamples: initial.minSamples,
      cooldownMin: initial.cooldownMin,
      config: initial.config ?? {},
    };
  }
  return {
    name: '',
    kind: 'failure_rate',
    workflowId: workflowId ?? null,
    severity: 'warning',
    enabled: true,
    windowMin: 60,
    threshold: 0.1,
    minSamples: 10,
    cooldownMin: 60,
    config: {},
  };
}

function fmtObserved(kind: WfAlertRuleKind, v: number): string {
  switch (kind) {
    case 'failure_rate': return `${(v * 100).toFixed(1)}%`;
    case 'sla_breach':   return `${Math.round(v)}ms`;
    case 'dlq_growth':   return `${Math.round(v)} 条`;
    case 'dead_trigger': return `${Math.round(v)} 分钟未触发`;
    default:             return String(v);
  }
}
