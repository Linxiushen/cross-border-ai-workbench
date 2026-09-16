'use client';

/**
 * RetryPolicyEditor —— 节点重试 / 超时 / 容错策略编辑器.
 *
 * 4 个 preset 一键填好:
 *   - none:       不重试, 失败直接抛
 *   - quick:      3 次, 2s 起步, 30s 上限
 *   - careful:    5 次, 5s 起步, 5min 上限, 出错继续(用于非关键节点)
 *   - external:   3 次, 10s 起步, 2min 上限, 配合长 timeout(用于外部 API)
 *
 * 后端 retries 字段对应 executor.service.ts 里的指数回退(2^attempt, cap 30s).
 * 这里多加 retryBackoffSec 字段, 由 stream A 的 retry-policy.ts 接住.
 */

import { useMemo } from 'react';

export interface RetryPolicy {
  retries?: number;
  retryBackoffSec?: number;
  timeoutSec?: number;
  continueOnError?: boolean;
}

interface Preset {
  key: 'none' | 'quick' | 'careful' | 'external' | 'custom';
  label: string;
  hint: string;
  value: RetryPolicy;
}

const PRESETS: Preset[] = [
  {
    key: 'none', label: '不重试', hint: '失败立即中断',
    value: { retries: 0, retryBackoffSec: 0, timeoutSec: 60, continueOnError: false },
  },
  {
    key: 'quick', label: '快速', hint: '3 次 / 2s 起步',
    value: { retries: 3, retryBackoffSec: 2, timeoutSec: 60, continueOnError: false },
  },
  {
    key: 'careful', label: '宽容', hint: '5 次 / 出错继续',
    value: { retries: 5, retryBackoffSec: 5, timeoutSec: 120, continueOnError: true },
  },
  {
    key: 'external', label: '外部 API', hint: '3 次 / 10s / 120s 超时',
    value: { retries: 3, retryBackoffSec: 10, timeoutSec: 120, continueOnError: false },
  },
];

interface Props {
  value: RetryPolicy;
  onChange: (next: RetryPolicy) => void;
  disabled?: boolean;
}

function matchPreset(v: RetryPolicy): Preset['key'] {
  for (const p of PRESETS) {
    const m = p.value;
    if ((v.retries ?? 0) === (m.retries ?? 0)
      && (v.retryBackoffSec ?? 0) === (m.retryBackoffSec ?? 0)
      && (v.timeoutSec ?? 60) === (m.timeoutSec ?? 60)
      && Boolean(v.continueOnError) === Boolean(m.continueOnError)) {
      return p.key;
    }
  }
  return 'custom';
}

export function RetryPolicyEditor({ value, onChange, disabled }: Props) {
  const matched = useMemo(() => matchPreset(value), [value]);

  const apply = (p: Preset) => onChange({ ...value, ...p.value });

  return (
    <div className="space-y-3">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">重试策略</div>

      <div className="grid grid-cols-2 gap-1.5">
        {PRESETS.map((p) => (
          <button
            type="button" key={p.key}
            disabled={disabled}
            onClick={() => apply(p)}
            className={
              'text-left text-[11px] px-2 py-1.5 rounded border transition-colors disabled:opacity-50 ' +
              (matched === p.key
                ? 'border-claude-orange bg-claude-50/60 text-ink-900'
                : 'border-cream-400 bg-white hover:border-ink-300')
            }
            title={p.hint}
          >
            <div className="font-medium leading-tight">{p.label}</div>
            <div className="text-[10px] text-ink-400 leading-tight">{p.hint}</div>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Field
          label="最多重试"
          value={value.retries ?? 0}
          min={0} max={10}
          onChange={(n) => onChange({ ...value, retries: n })}
          disabled={disabled}
        />
        <Field
          label="退避基数(秒)"
          value={value.retryBackoffSec ?? 2}
          min={0} max={120}
          onChange={(n) => onChange({ ...value, retryBackoffSec: n })}
          disabled={disabled}
          hint="实际间隔 = base × 2^attempt, 上限 30s"
        />
        <Field
          label="超时(秒)"
          value={value.timeoutSec ?? 60}
          min={1} max={600}
          onChange={(n) => onChange({ ...value, timeoutSec: n })}
          disabled={disabled}
        />
        <div className="flex items-end">
          <label className="inline-flex items-center gap-2 text-[11px] text-ink-700 select-none">
            <input
              type="checkbox"
              checked={Boolean(value.continueOnError)}
              onChange={(e) => onChange({ ...value, continueOnError: e.target.checked })}
              disabled={disabled}
              className="accent-claude-orange"
            />
            出错继续(节点失败不中断整个工作流)
          </label>
        </div>
      </div>

      {(value.retries ?? 0) > 0 && (
        <RetryPreview retries={value.retries!} base={value.retryBackoffSec ?? 2} />
      )}
    </div>
  );
}

function Field({
  label, value, onChange, min, max, disabled, hint,
}: { label: string; value: number; onChange: (n: number) => void; min: number; max: number; disabled?: boolean; hint?: string }) {
  return (
    <div>
      <label className="block text-[11px] text-ink-600 mb-0.5">{label}</label>
      <input
        type="number"
        min={min} max={max}
        value={Number.isFinite(value) ? value : 0}
        disabled={disabled}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isNaN(n)) return;
          onChange(Math.min(max, Math.max(min, n)));
        }}
        className="w-full border border-ink-200 rounded px-2 py-1 text-sm outline-none focus:border-claude-orange disabled:bg-cream-100"
      />
      {hint && <div className="text-[10px] text-ink-400 mt-0.5 leading-tight">{hint}</div>}
    </div>
  );
}

function RetryPreview({ retries, base }: { retries: number; base: number }) {
  const cap = 30;
  const sched: number[] = [];
  for (let i = 1; i <= retries; i++) {
    sched.push(Math.min(cap, base * Math.pow(2, i - 1)));
  }
  const total = sched.reduce((a, b) => a + b, 0);
  return (
    <div className="text-[10px] text-ink-500 bg-cream-100 rounded px-2 py-1.5">
      <div className="font-mono">间隔: {sched.map((s) => `${s}s`).join(' → ')}</div>
      <div className="mt-0.5">总延迟 ≈ {total}s({retries} 次重试)</div>
    </div>
  );
}
