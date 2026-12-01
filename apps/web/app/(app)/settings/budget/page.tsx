'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/**
 * 预算与告警 —— 一页内：
 *   1) 顶部 KPI（MTD / 预测月底 / 占预算比例）
 *   2) 表单：月度限额 + 多档阈值 + 收件人邮箱
 *   3) Actual vs Forecast 折线图（recharts，带信心带）
 *   4) 已触发的历史告警
 *
 * 所有交互失败都 toast.error，保存成功 toast.success。
 */

const BudgetChart = dynamic(() => import('./_chart').then((m) => m.BudgetChart), {
  ssr: false,
  loading: () => (
    <div className="h-72 w-full flex items-center justify-center text-sm text-ink-400 animate-pulse">
      加载图表…
    </div>
  ),
});

type Forecast = {
  period: string;
  daysInMonth: number;
  daysElapsed: number;
  mtdSpentUsd: number;
  projectedMonthEndUsd: number;
  lowerBoundUsd: number;
  upperBoundUsd: number;
  paceUsdPerDay: number;
  regressionSlope: number;
  regressionIntercept: number;
  dailyActual: Array<{ day: string; costUsd: number }>;
  dailyForecast: Array<{ day: string; costUsd: number; lower: number; upper: number }>;
  monthlyLimitUsd: number | null;
  usagePct: number | null;
  projectedUsagePct: number | null;
  willExceed: boolean;
  thresholds: number[];
  crossedThresholds: number[];
};

type Budget = {
  id: string;
  tenantId: string;
  periodKind: string;
  monthlyLimitUsd: number;
  alertThresholds: number[];
  notifyEmails: string[];
  enabled: boolean;
};

type FiredAlert = {
  id: string;
  tenantId: string;
  budgetId: string;
  level: number;
  period: string;
  firedAt: string;
};

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/v1${path}`, {
    ...(init || {}),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
      ...(init?.headers || {}),
    },
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(text || `HTTP ${r.status}`);
  }
  return (await r.json()) as T;
}

export default function BudgetSettingsPage() {
  return (
    <Suspense fallback={<main className="px-10 py-12 text-ink-400">加载中…</main>}>
      <BudgetInner />
    </Suspense>
  );
}

function BudgetInner() {
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [budget, setBudget] = useState<Budget | null>(null);
  const [fired, setFired] = useState<FiredAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [limitInput, setLimitInput] = useState<string>('100');
  const [thresholdsInput, setThresholdsInput] = useState<string>('50,80,100');
  const [emailsInput, setEmailsInput] = useState<string>('');
  const [enabled, setEnabled] = useState<boolean>(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [f, b, fr] = await Promise.all([
        apiFetch<Forecast>('/budget/forecast'),
        apiFetch<Budget | null>('/budget/current').catch(() => null),
        apiFetch<FiredAlert[]>('/budget/fired?limit=20').catch(() => []),
      ]);
      setForecast(f);
      setBudget(b);
      setFired(fr || []);
      if (b) {
        setLimitInput(String(b.monthlyLimitUsd ?? 0));
        setThresholdsInput((b.alertThresholds ?? []).join(','));
        setEmailsInput((b.notifyEmails ?? []).join(','));
        setEnabled(b.enabled);
      }
    } catch (e: any) {
      toast.error(`加载失败：${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const onSave = async () => {
    setSaving(true);
    try {
      const monthlyLimitUsd = Number(limitInput);
      if (!isFinite(monthlyLimitUsd) || monthlyLimitUsd < 0) {
        toast.error('请输入有效的预算金额');
        return;
      }
      const alertThresholds = thresholdsInput
        .split(/[,，\s]+/)
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n > 0 && n <= 500);
      const notifyEmails = emailsInput
        .split(/[,，\s;；]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /.+@.+\..+/.test(s));
      await apiFetch<Budget>('/budget', {
        method: 'POST',
        body: JSON.stringify({
          monthlyLimitUsd,
          alertThresholds: alertThresholds.length ? alertThresholds : [50, 80, 100],
          notifyEmails,
          enabled,
        }),
      });
      toast.success('已保存');
      await reload();
    } catch (e: any) {
      toast.error(`保存失败：${e?.message ?? e}`);
    } finally {
      setSaving(false);
    }
  };

  const headerKpis = useMemo(() => {
    if (!forecast) return null;
    return [
      { label: '本月已花', value: `$${forecast.mtdSpentUsd.toFixed(2)}`, sub: `共 ${forecast.daysElapsed}/${forecast.daysInMonth} 天` },
      { label: '月底预测', value: `$${forecast.projectedMonthEndUsd.toFixed(2)}`, sub: `±$${((forecast.upperBoundUsd - forecast.lowerBoundUsd) / 2).toFixed(2)}` },
      { label: '日均速率', value: `$${forecast.paceUsdPerDay.toFixed(2)}`, sub: `回归 $${forecast.regressionSlope.toFixed(2)}/d` },
      {
        label: '预算占用',
        value: forecast.projectedUsagePct === null ? '—' : `${forecast.projectedUsagePct.toFixed(1)}%`,
        sub: forecast.monthlyLimitUsd === null ? '未设置预算' : `预算 $${forecast.monthlyLimitUsd.toFixed(2)}`,
        warn: forecast.willExceed,
      },
    ];
  }, [forecast]);

  if (loading && !forecast) {
    return <main className="px-10 py-12 text-ink-400">加载中…</main>;
  }

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-6xl mx-auto">
      <div className="mb-8">
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">预算与告警</h1>
        <p className="text-ink-500 mt-2">
          为本租户设置月度 AI 成本预算，并在接近上限时通过站内消息 + 邮件提醒相关人员。
        </p>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {headerKpis?.map((k) => (
          <div
            key={k.label}
            className={`bg-white border rounded-2xl p-5 ${k.warn ? 'border-claude-orange/60 bg-claude-orange/5' : 'border-cream-400'}`}
          >
            <div className="text-[11px] uppercase tracking-eyebrow text-ink-400 font-medium">{k.label}</div>
            <div className={`mt-1 font-serif text-2xl tabular-nums ${k.warn ? 'text-claude-orange' : 'text-ink-900'}`}>
              {k.value}
            </div>
            <div className="text-xs text-ink-500 mt-1">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Chart */}
      <div className="bg-white border border-cream-400 rounded-2xl p-6 mb-8">
        <div className="flex items-baseline justify-between mb-3">
          <div className="font-serif text-lg text-ink-900">实际 vs 预测（累计成本，USD）</div>
          {forecast && (
            <div className="text-xs text-ink-500">
              区间 [${forecast.lowerBoundUsd.toFixed(2)}, ${forecast.upperBoundUsd.toFixed(2)}]
            </div>
          )}
        </div>
        <div className="h-72 w-full">
          {forecast && (
            <BudgetChart
              actual={forecast.dailyActual}
              forecast={forecast.dailyForecast}
              limit={forecast.monthlyLimitUsd}
            />
          )}
        </div>
      </div>

      {/* Form */}
      <div className="bg-white border border-cream-400 rounded-2xl p-6 mb-8">
        <div className="font-serif text-lg text-ink-900 mb-4">预算配置</div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <label htmlFor="monthly-budget" className="block text-sm font-medium text-ink-700 mb-1">月度预算（USD）</label>
            <input
              id="monthly-budget"
              type="number"
              step="1"
              min="0"
              value={limitInput}
              onChange={(e) => setLimitInput(e.target.value)}
              className="w-full px-3 py-2 border border-cream-400 rounded-lg bg-cream-50 focus:outline-none focus:ring-2 focus:ring-claude-orange/40"
            />
            <p className="text-xs text-ink-400 mt-1">本月所有 Agent run 累计的 cost USD。</p>
          </div>
          <div>
            <label htmlFor="budget-thresholds" className="block text-sm font-medium text-ink-700 mb-1">告警阈值（%，逗号分隔）</label>
            <input
              id="budget-thresholds"
              type="text"
              value={thresholdsInput}
              onChange={(e) => setThresholdsInput(e.target.value)}
              placeholder="50, 80, 100"
              className="w-full px-3 py-2 border border-cream-400 rounded-lg bg-cream-50 focus:outline-none focus:ring-2 focus:ring-claude-orange/40"
            />
            <p className="text-xs text-ink-400 mt-1">每跨越一档发一次（同月内不重复）。</p>
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="budget-emails" className="block text-sm font-medium text-ink-700 mb-1">通知邮箱（逗号分隔）</label>
            <input
              id="budget-emails"
              type="text"
              value={emailsInput}
              onChange={(e) => setEmailsInput(e.target.value)}
              placeholder="ops@example.com, finance@example.com"
              className="w-full px-3 py-2 border border-cream-400 rounded-lg bg-cream-50 focus:outline-none focus:ring-2 focus:ring-claude-orange/40"
            />
            <p className="text-xs text-ink-400 mt-1">除站内通知外，也会发邮件给这些地址（接邮件服务后自动启用）。</p>
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-700 lg:col-span-2">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-4 h-4 accent-claude-orange"
            />
            启用预算告警
          </label>
        </div>
        <div className="mt-6 flex gap-3">
          <button
            onClick={onSave}
            disabled={saving}
            className="px-4 py-2 bg-claude-orange text-white rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {saving ? '保存中…' : '保存预算配置'}
          </button>
          <button
            onClick={reload}
            className="px-4 py-2 border border-cream-400 text-ink-700 rounded-lg hover:bg-cream-100 transition-colors"
          >
            刷新
          </button>
          {budget?.id && (
            <button
              onClick={async () => {
                if (!budget.id) return;
                if (!confirm('确认删除当前预算配置？')) return;
                try {
                  await apiFetch(`/budget/${budget.id}`, { method: 'DELETE' });
                  toast.success('已删除');
                  setBudget(null);
                  setLimitInput('100');
                  setThresholdsInput('50,80,100');
                  setEmailsInput('');
                  setEnabled(true);
                  await reload();
                } catch (e: any) {
                  toast.error(`删除失败：${e?.message ?? e}`);
                }
              }}
              className="ml-auto px-4 py-2 text-ink-500 hover:text-claude-orange transition-colors"
            >
              删除当前预算
            </button>
          )}
        </div>
      </div>

      {/* Threshold status pills */}
      {forecast && forecast.monthlyLimitUsd != null && (
        <div className="bg-cream-100 border border-cream-400 rounded-2xl p-5 mb-8">
          <div className="text-sm font-medium text-ink-800 mb-3">阈值状态（基于月底预测）</div>
          <div className="flex flex-wrap gap-2">
            {forecast.thresholds.map((t) => {
              const crossed = forecast.crossedThresholds.includes(t);
              return (
                <span
                  key={t}
                  className={`px-2.5 py-1 rounded-full text-xs ${
                    crossed
                      ? 'bg-claude-orange text-white'
                      : 'bg-white text-ink-500 border border-cream-400'
                  }`}
                >
                  {t}% {crossed ? '已触发' : '未触发'}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Fired history */}
      <div className="bg-white border border-cream-400 rounded-2xl p-6">
        <div className="font-serif text-lg text-ink-900 mb-3">最近告警记录</div>
        {fired.length === 0 ? (
          <p className="text-sm text-ink-400">暂无告警记录。</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-eyebrow text-ink-400 border-b border-cream-300">
                <th className="py-2">周期</th>
                <th className="py-2">阈值</th>
                <th className="py-2">触发时间</th>
              </tr>
            </thead>
            <tbody>
              {fired.map((row) => (
                <tr key={row.id} className="border-b border-cream-200 last:border-0">
                  <td className="py-2 text-ink-800 font-medium">{row.period}</td>
                  <td className="py-2">
                    <span className="px-2 py-0.5 rounded-full bg-claude-orange/10 text-claude-orange text-xs">
                      {row.level}%
                    </span>
                  </td>
                  <td className="py-2 text-ink-500 tabular-nums">{new Date(row.firedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  );
}
