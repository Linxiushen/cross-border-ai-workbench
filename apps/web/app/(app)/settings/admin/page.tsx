'use client';

import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { api, ApiError } from '@/lib/api';
import { usePolling } from '@/lib/use-polling';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DynamicChartFallback } from '@/components/skeletons/chart-skeleton';

type Tab = 'cost' | 'budgets' | 'alerts' | 'approvals' | 'chains';

const PollingContext = React.createContext<{ enabled: boolean; intervalMs: number }>({ enabled: true, intervalMs: 30_000 });

const TIER_COLORS = { haiku: '#10b981', sonnet: '#3b82f6', opus: '#dc2626' };

// Dynamic-load recharts chart components — keeps the recharts bundle (~95 KB gz with Brush +
// ReferenceLine + AreaChart) out of the /settings/admin first-load. Used by CostPanel,
// ChainsPanel, and TenantTrend (inside BudgetsPanel). Each panel is conditionally rendered
// only when its tab is active, so non-cost/non-chains tabs never trigger the chunk fetch.
// DynamicChartFallback (variant='cost') keeps layout stable while the chunk streams in.
const DailyCostChart = dynamic(
  () => import('./_charts/daily-cost-chart').then((m) => ({ default: m.DailyCostChart })),
  { ssr: false, loading: () => <DynamicChartFallback variant="cost" /> },
);
const PlanStepP95TrendChart = dynamic(
  () => import('./_charts/plan-step-p95-chart').then((m) => ({ default: m.PlanStepP95TrendChart })),
  { ssr: false, loading: () => <DynamicChartFallback variant="cost" /> },
);
const TenantTrendChart = dynamic(
  () => import('./_charts/tenant-trend-chart').then((m) => ({ default: m.TenantTrendChart })),
  { ssr: false, loading: () => <DynamicChartFallback variant="cost" /> },
);

export default function AdminPage() {
  const [tab, setTab] = useState<Tab>('cost');
  const [forbidden, setForbidden] = useState(false);
  const [pollEnabled, setPollEnabled] = useState(true);

  // 探测一下当前用户是不是 admin —— 拉一个 admin-only 端点，401/403 时显示提示
  useEffect(() => {
    api.adminSavingsReport(1).catch((e) => {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setForbidden(true);
    });
  }, []);

  if (forbidden) {
    return (
      <div className="p-8">
        <h1 className="text-2xl font-semibold mb-2">Admin</h1>
        <p className="text-ink-700">该面板需要 admin 权限。请联系 owner 把你的邮箱加到 <code className="font-mono text-sm bg-cream-200 px-1 rounded">ADMIN_EMAILS</code>。</p>
      </div>
    );
  }

  return (
    <PollingContext.Provider value={{ enabled: pollEnabled, intervalMs: 30_000 }}>
      <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl mx-auto">
        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-2xl font-semibold mb-1">Admin · 平台运营</h1>
            <p className="text-sm text-ink-600">LLM 成本、租户预算、告警历史</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={pollEnabled}
              onChange={(e) => setPollEnabled(e.target.checked)}
              className="accent-claude-orange"
            />
            自动刷新 (30s)
          </label>
        </div>

        <div className="border-b border-ink-200 mb-6 flex gap-1 overflow-x-auto">
          {(['cost', 'budgets', 'alerts', 'approvals', 'chains'] as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] shrink-0 ${
                tab === t
                  ? 'border-claude-orange text-claude-orange'
                  : 'border-transparent text-ink-600 hover:text-ink-900'
              }`}
            >
              {t === 'cost' ? '成本' : t === 'budgets' ? '预算' : t === 'alerts' ? '告警' : t === 'approvals' ? '审批队列' : '工具链'}
            </button>
          ))}
        </div>

        {tab === 'cost' && <CostPanel />}
        {tab === 'budgets' && <BudgetsPanel />}
        {tab === 'alerts' && <AlertsPanel />}
        {tab === 'approvals' && <ApprovalsPanel />}
        {tab === 'chains' && <ChainsPanel />}
      </div>
    </PollingContext.Provider>
  );
}

function FreshnessIndicator({ lastUpdatedAt, loading }: { lastUpdatedAt: Date | null; loading: boolean }) {
  const [_, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 5000);
    return () => clearInterval(t);
  }, []);
  if (!lastUpdatedAt) return <span className="text-xs text-ink-400">{loading ? '载入中…' : ''}</span>;
  const secsAgo = Math.floor((Date.now() - lastUpdatedAt.getTime()) / 1000);
  const label = secsAgo < 5 ? '刚刚' : secsAgo < 60 ? `${secsAgo}s 前` : `${Math.floor(secsAgo / 60)}m 前`;
  return (
    <span className="text-xs text-ink-500 flex items-center gap-1.5">
      {loading && <span className="w-1.5 h-1.5 rounded-full bg-claude-orange animate-pulse" />}
      更新于 {label}
    </span>
  );
}

// ───── 成本面板 ─────

function CostPanel() {
  const polling = React.useContext(PollingContext);
  const [days, setDays] = useState(30);
  const [dim, setDim] = useState<'model' | 'user' | 'tenant'>('model');

  const costQ = usePolling(() => api.adminDailyCost(days), { ...polling, deps: [days] });
  const savingsQ = usePolling(() => api.adminSavingsReport(days), { ...polling, deps: [days] });
  const breakdownQ = usePolling(() => api.adminBreakdown(dim, days, 20), { ...polling, deps: [dim, days] });
  const series = costQ.data?.series ?? [];
  const savings = savingsQ.data;
  const breakdown = breakdownQ.data?.rows ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <label htmlFor="router-cost-window" className="text-sm text-ink-600">窗口</label>
          <select
            id="router-cost-window"
            value={days}
            onChange={(e) => setDays(parseInt(e.target.value, 10))}
            className="text-sm border border-ink-200 rounded px-2 py-1 bg-white"
          >
            <option value={7}>最近 7 天</option>
            <option value={30}>最近 30 天</option>
            <option value={90}>最近 90 天</option>
          </select>
        </div>
        <div className="flex items-center gap-3">
          <FreshnessIndicator lastUpdatedAt={costQ.lastUpdatedAt} loading={costQ.loading} />
          <button onClick={() => { costQ.refresh(); savingsQ.refresh(); breakdownQ.refresh(); }} className="text-xs text-ink-600 hover:text-ink-900 border border-ink-200 px-2 py-0.5 rounded">
            手动刷新
          </button>
        </div>
      </div>

      {/* 总览卡片 */}
      {savings?.totals && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card label="实际支出" value={`$${savings.totals.actualUsd.toFixed(2)}`} />
          <Card label="全 Opus 基线" value={`$${savings.totals.baselineUsd.toFixed(2)}`} />
          <Card label="节省" value={`$${savings.totals.savedUsd.toFixed(2)}`} accent="green" />
          <Card label="节省率" value={`${savings.totals.savedPct.toFixed(1)}%`} accent="green" />
        </div>
      )}

      {/* 成本趋势 */}
      <Panel title="每日成本（按 tier 堆叠）" right={series.length > 7 ? <span className="text-xs text-ink-500">底部蓝条可拖动 / 缩放</span> : null}>
        {series.length === 0 ? (
          <Empty hint="还没有 LLM 调用 / cron 还没跑过。手动: POST /admin/router/rollup" />
        ) : (
          <DailyCostChart series={series} />
        )}
      </Panel>

      {/* Breakdown 表 */}
      <Panel
        title="Breakdown"
        right={
          <select
            aria-label="成本明细维度"
            value={dim}
            onChange={(e) => setDim(e.target.value as any)}
            className="text-sm border border-ink-200 rounded px-2 py-1 bg-white"
          >
            <option value="model">按 Model</option>
            <option value="user">按 User</option>
            <option value="tenant">按 Tenant</option>
          </select>
        }
      >
        {breakdown.length === 0 ? (
          <Empty />
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-ink-600 text-sm uppercase">
              <tr>
                <th className="py-2 px-3">键</th>
                <th className="py-2 px-3">Tier</th>
                <th className="py-2 px-3 text-right">调用</th>
                <th className="py-2 px-3 text-right">In tokens</th>
                <th className="py-2 px-3 text-right">Out tokens</th>
                <th className="py-2 px-3 text-right">实际 USD</th>
                <th className="py-2 px-3 text-right">节省 USD</th>
              </tr>
            </thead>
            <tbody>
              {breakdown.map((r, i) => (
                <tr key={i} className="border-t border-ink-100">
                  <td className="py-2 px-3 font-mono text-xs">{r.model ?? r.userId ?? r.tenantId ?? '—'}</td>
                  <td className="py-2 px-3">
                    <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: (TIER_COLORS as any)[r.tier] + '22', color: (TIER_COLORS as any)[r.tier] }}>
                      {r.tier}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-right">{r.calls.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right">{r.inputTokens.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right">{r.outputTokens.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right">${r.actualUsd.toFixed(4)}</td>
                  <td className="py-2 px-3 text-right text-green-700">${r.savedUsd.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

// ───── 预算面板 ─────

function BudgetsPanel() {
  const polling = React.useContext(PollingContext);
  const [form, setForm] = useState({ tenantId: '', softCapUsd: '', hardCapUsd: '', notifyEmail: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const budgetsQ = usePolling(() => api.adminListBudgets(), polling);
  const rows: any[] = budgetsQ.data ?? [];
  const refresh = budgetsQ.refresh;

  const submit = async () => {
    setMsg(null);
    try {
      await api.adminSetBudget({
        tenantId: form.tenantId,
        softCapUsd: parseFloat(form.softCapUsd),
        hardCapUsd: form.hardCapUsd ? parseFloat(form.hardCapUsd) : null,
        notifyEmail: form.notifyEmail || null,
      });
      setMsg('saved');
      setForm({ tenantId: '', softCapUsd: '', hardCapUsd: '', notifyEmail: '' });
      refresh();
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <FreshnessIndicator lastUpdatedAt={budgetsQ.lastUpdatedAt} loading={budgetsQ.loading} />
      </div>
      <Panel title="新增 / 修改预算">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <input placeholder="tenantId (UUID)" value={form.tenantId} onChange={(e) => setForm({ ...form, tenantId: e.target.value })} className="border border-ink-200 rounded px-3 py-2 text-sm font-mono" />
          <input type="number" placeholder="soft cap USD" value={form.softCapUsd} onChange={(e) => setForm({ ...form, softCapUsd: e.target.value })} className="border border-ink-200 rounded px-3 py-2 text-sm" />
          <input type="number" placeholder="hard cap USD (可选)" value={form.hardCapUsd} onChange={(e) => setForm({ ...form, hardCapUsd: e.target.value })} className="border border-ink-200 rounded px-3 py-2 text-sm" />
          <input placeholder="notifyEmail (可选)" value={form.notifyEmail} onChange={(e) => setForm({ ...form, notifyEmail: e.target.value })} className="border border-ink-200 rounded px-3 py-2 text-sm" />
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button onClick={submit} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm hover:bg-claude-orange/90">保存</button>
          <RecommendButton tenantId={form.tenantId} onApply={(soft, hard) => setForm({ ...form, softCapUsd: String(soft), hardCapUsd: String(hard) })} />
          {msg && <span className="text-sm text-ink-600">{msg}</span>}
        </div>
      </Panel>

      <Panel title="现有预算">
        {rows.length === 0 ? (
          <Empty hint="还没有租户配预算" />
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-ink-600 text-sm uppercase">
              <tr>
                <th className="py-2 px-3">Tenant</th>
                <th className="py-2 px-3 w-72">当月消耗</th>
                <th className="py-2 px-3 text-right">Soft</th>
                <th className="py-2 px-3 text-right">Hard</th>
                <th className="py-2 px-3">通知</th>
                <th className="py-2 px-3"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: any) => (
                <React.Fragment key={r.tenantId}>
                  <tr
                    className="border-t border-ink-100 align-middle hover:bg-cream-50 cursor-pointer"
                    onClick={() => setExpanded(expanded === r.tenantId ? null : r.tenantId)}
                  >
                    <td className="py-2 px-3 font-mono text-xs">
                      <span className="text-ink-400 mr-1">{expanded === r.tenantId ? '▾' : '▸'}</span>
                      {r.tenantId.slice(0, 8)}…
                    </td>
                    <td className="py-2 px-3"><SpendBar spent={r.monthSpentUsd} soft={r.softCapUsd} hard={r.hardCapUsd} /></td>
                    <td className="py-2 px-3 text-right">${r.softCapUsd}</td>
                    <td className="py-2 px-3 text-right">{r.hardCapUsd != null ? `$${r.hardCapUsd}` : '—'}</td>
                    <td className="py-2 px-3 text-xs">{r.notifyEmail ?? '—'}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setForm({
                            tenantId: r.tenantId,
                            softCapUsd: String(r.softCapUsd),
                            hardCapUsd: r.hardCapUsd != null ? String(r.hardCapUsd) : '',
                            notifyEmail: r.notifyEmail ?? '',
                          });
                        }}
                        className="text-xs text-claude-orange hover:underline mr-3"
                      >
                        编辑
                      </button>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!(await confirmDialog({ title: `移除 ${r.tenantId.slice(0,8)}… 的预算?`, body: '将取消该租户的所有降级保护。', confirmText: '移除', danger: true }))) return;
                          await api.adminDeleteBudget(r.tenantId);
                          refresh();
                        }}
                        className="text-xs text-red-600 hover:underline"
                      >
                        删除
                      </button>
                    </td>
                  </tr>
                  {expanded === r.tenantId && (
                    <tr className="bg-cream-50 border-t border-ink-100">
                      <td colSpan={6} className="px-3 py-4">
                        <TenantTrend tenantId={r.tenantId} softCapUsd={r.softCapUsd} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

function ChainsPanel() {
  const polling = React.useContext(PollingContext);
  const chainsQ = usePolling(() => api.adminToolChainReport(100), polling);
  const prunerQ = usePolling(() => api.adminToolPrunerStats(), polling);
  const p95Q = usePolling(() => api.adminPlanStepP95(7), polling);
  const [trendDays, setTrendDays] = useState(30);
  const [trendTool, setTrendTool] = useState<string>('');
  const seriesQ = usePolling(
    () => api.adminPlanStepSeries(trendDays, trendTool || undefined),
    { ...polling, deps: [trendDays, trendTool] },
  );
  const rows = chainsQ.data ?? [];
  const pruner = prunerQ.data;
  const p95 = p95Q.data;
  const series = seriesQ.data ?? [];
  const [msg, setMsg] = useState<string | null>(null);

  // 按 prevTool group，每组按 count desc。__START__ 单独放最前
  const grouped = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = grouped.get(r.prevTool) ?? [];
    list.push(r);
    grouped.set(r.prevTool, list);
  }
  const orderedKeys = Array.from(grouped.keys()).sort((a, b) => {
    if (a === '__START__') return -1;
    if (b === '__START__') return 1;
    return a.localeCompare(b);
  });
  const totalTransitions = rows.reduce((s, r) => s + r.count, 0);

  const invalidate = async () => {
    setMsg('清缓存中…');
    try {
      await api.adminToolChainInvalidate();
      setMsg('已清 — 下次 LLM call 会重新拉链 hint');
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-600">
            {totalTransitions} 次工具转移 · {grouped.size} 个 prev 节点
          </span>
          <FreshnessIndicator lastUpdatedAt={chainsQ.lastUpdatedAt} loading={chainsQ.loading} />
        </div>
        <div className="flex items-center gap-3">
          {msg && <span className="text-xs text-ink-600">{msg}</span>}
          <button onClick={invalidate} className="text-xs border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-100">
            清 hint 缓存
          </button>
        </div>
      </div>

      {/* Tool pruner stats */}
      {pruner && (
        <Panel
          title={`Tool pruner · ${pruner.enabled ? '已启用' : '已禁用'}`}
          right={
            <span className="text-xs text-ink-500">
              {pruner.calls} 次调用 · 剪枝 {pruner.pruned}
              {pruner.coldStart.skips > 0 && (
                <span className="ml-2" title={`新用户前 ${pruner.coldStart.threshold} 个对话强制不剪枝`}>
                  · cold-start 跳过 {pruner.coldStart.skips}
                </span>
              )}
            </span>
          }
        >
          {pruner.calls === 0 ? (
            <Empty hint="还没有 LLM 调用 — agent 跑过后会自动统计" />
          ) : (
            <>
              {pruner.unusedAlerts.tools.length > 0 && (
                <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="text-sm font-medium text-amber-800 mb-1">
                    ⚠ 有 {pruner.unusedAlerts.tools.length} 个工具被判定 "似乎已不被使用"
                  </div>
                  <div className="text-xs text-amber-700 mb-2">
                    连续 {pruner.unusedAlerts.threshold} 次被 pruner 剪掉、0 次保留 —— 进入 {pruner.unusedAlerts.graceDays} 天观察期，期间被调用会自动撤销
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {pruner.unusedAlerts.tools.map((t) => (
                      <span key={t.name} className={`inline-flex items-center gap-1.5 text-xs font-mono px-2 py-0.5 rounded ${
                        t.status === 'confirmed_unused'
                          ? 'bg-red-100 text-red-800 border border-red-300'
                          : 'bg-amber-100 text-amber-900 border border-amber-300'
                      }`}>
                        <code>{t.name}</code>
                        {t.status === 'confirmed_unused' ? (
                          <span className="text-[10px]">✗ confirmed</span>
                        ) : (
                          <span className="text-[10px]">观察 {t.graceRemainingHours}h 剩</span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                <Card label="累计省下" value={`${pruner.inputTokensSaved.toLocaleString()} tokens`} accent="green" />
                <Card label="不剪枝总量" value={`${pruner.inputTokensWouldHaveBeen.toLocaleString()} tokens`} />
                <Card label="省比例" value={`${pruner.savedPct}%`} accent="green" />
              </div>
              <table className="w-full text-sm">
                <thead className="text-left text-ink-600 text-sm uppercase">
                  <tr>
                    <th className="py-2 px-3">工具</th>
                    <th className="py-2 px-3 text-right">保留</th>
                    <th className="py-2 px-3 text-right">剪掉</th>
                    <th className="py-2 px-3">drop rate</th>
                  </tr>
                </thead>
                <tbody>
                  {pruner.byTool.map((t) => (
                    <tr key={t.name} className="border-t border-ink-100">
                      <td className="py-2 px-3 font-mono text-xs">{t.name}</td>
                      <td className="py-2 px-3 text-right">{t.kept}</td>
                      <td className="py-2 px-3 text-right text-ink-500">{t.dropped}</td>
                      <td className="py-2 px-3">
                        <div className="bg-ink-100 rounded h-4 relative overflow-hidden w-48">
                          <div
                            className={`absolute top-0 left-0 h-full ${t.dropRate > 0.7 ? 'bg-red-400' : t.dropRate > 0.4 ? 'bg-amber-400' : 'bg-emerald-400'}`}
                            style={{ width: `${t.dropRate * 100}%` }}
                          />
                          <span className="absolute inset-0 flex items-center px-2 text-xs">{(t.dropRate * 100).toFixed(1)}%</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-ink-500 mt-2">
                drop rate 高 = 该工具很少和用户请求语义相关，是 pruning 的主要受益者；low = 几乎每个对话都用到（核心工具）
              </p>

              {/* A/B 实验对照 */}
              {(pruner.ab.control + pruner.ab.pruned > 0) && (
                <div className="mt-5 pt-4 border-t border-ink-100">
                  <h3 className="text-sm font-semibold mb-2">A/B 实验 (tool_pruning_ab)</h3>
                  <p className="text-xs text-ink-500 mb-3">
                    创建 flag <code className="font-mono bg-cream-100 px-1 rounded">tool_pruning_ab</code>
                    {' '}with variants <code className="font-mono">control</code> / <code className="font-mono">pruned</code> 启用对照。
                    control 组始终看全部工具，配合 model_usage + AttributionEvent 衡量真实影响。
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <ABCell label="control（不剪枝）" count={pruner.ab.control} color="bg-blue-100 text-blue-700" />
                    <ABCell label="pruned（剪枝）" count={pruner.ab.pruned} color="bg-emerald-100 text-emerald-700" />
                    <ABCell label="no_flag（默认剪枝）" count={pruner.ab.no_flag} color="bg-cream-100 text-ink-700" />
                  </div>
                </div>
              )}
            </>
          )}
        </Panel>
      )}

      {/* Plan step 长期趋势折线 —— 走 plan_step_daily_p95 rollup */}
      {series.length > 0 && (
        <Panel
          title="Plan step P95 趋势 (rollup)"
          right={
            <div className="flex items-center gap-2">
              <select
                value={trendTool}
                onChange={(e) => setTrendTool(e.target.value)}
                className="text-xs border border-ink-200 rounded px-2 py-1 bg-white"
              >
                <option value="">全部工具叠加</option>
                {Array.from(new Set(series.map((s) => s.toolName))).sort().map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <select
                value={trendDays}
                onChange={(e) => setTrendDays(parseInt(e.target.value, 10))}
                className="text-xs border border-ink-200 rounded px-2 py-1 bg-white"
              >
                <option value={14}>14d</option>
                <option value={30}>30d</option>
                <option value={60}>60d</option>
                <option value={90}>90d</option>
                <option value={180}>180d</option>
              </select>
            </div>
          }
        >
          <PlanStepP95TrendChart series={series} />
        </Panel>
      )}

      {/* Plan step P95 / 趋势 */}
      {p95 && p95.byTool.length > 0 && (
        <Panel
          title={`Plan step 耗时 (P95) · 最近 ${p95.windowDays} 天 (实时)`}
          right={<span className="text-xs text-ink-500">{p95.byTool.length} 个工具</span>}
        >
          <table className="w-full text-sm">
            <thead className="text-left text-ink-600 text-sm uppercase">
              <tr>
                <th className="py-2 px-3">工具</th>
                <th className="py-2 px-3 text-right">次数</th>
                <th className="py-2 px-3 text-right">avg</th>
                <th className="py-2 px-3 text-right">P50</th>
                <th className="py-2 px-3 text-right">P95</th>
                <th className="py-2 px-3 text-right">P99</th>
                <th className="py-2 px-3 text-right">max</th>
              </tr>
            </thead>
            <tbody>
              {p95.byTool.map((r) => (
                <tr key={r.toolName} className="border-t border-ink-100">
                  <td className="py-2 px-3 font-mono text-xs">{r.toolName}</td>
                  <td className="py-2 px-3 text-right">{r.count}</td>
                  <td className="py-2 px-3 text-right text-ink-500">{formatMs(r.avgMs)}</td>
                  <td className="py-2 px-3 text-right">{formatMs(r.p50Ms)}</td>
                  <td className={`py-2 px-3 text-right font-medium ${r.p95Ms > 10000 ? 'text-red-600' : r.p95Ms > 3000 ? 'text-amber-600' : ''}`}>
                    {formatMs(r.p95Ms)}
                  </td>
                  <td className="py-2 px-3 text-right text-ink-500">{formatMs(r.p99Ms)}</td>
                  <td className="py-2 px-3 text-right text-ink-400">{formatMs(r.maxMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-ink-500 mt-2">
            P95 红 (&gt;10s) 表示用户大概率会感到卡顿；按这个排序找最该优化的工具
          </p>
        </Panel>
      )}

      {rows.length === 0 ? (
        <Empty hint="还没有工具调用数据 — agent 跑过几次后会自动积累" />
      ) : (
        <div className="space-y-4">
          {orderedKeys.map((prev) => {
            const list = grouped.get(prev)!.sort((a, b) => b.count - a.count);
            const groupTotal = list.reduce((s, r) => s + r.count, 0);
            return (
              <Panel
                key={prev}
                title={prev === '__START__' ? '对话起始 → 第一个工具' : `${prev} → 下一步`}
                right={<span className="text-xs text-ink-500">{groupTotal} 次</span>}
              >
                <div className="space-y-2">
                  {list.slice(0, 10).map((r) => {
                    const pct = (r.count / groupTotal) * 100;
                    return (
                      <div key={r.nextTool} className="flex items-center gap-3">
                        <div className="w-40 text-sm font-mono">{r.nextTool}</div>
                        <div className="flex-1 bg-ink-100 rounded h-5 relative overflow-hidden">
                          <div
                            className="absolute top-0 left-0 h-full bg-claude-orange/70 transition-all"
                            style={{ width: `${pct}%` }}
                          />
                          <span className="absolute inset-0 flex items-center px-2 text-xs text-ink-700 font-medium">
                            {r.count} 次 · {pct.toFixed(1)}%
                          </span>
                        </div>
                        <span className="text-xs text-ink-400 w-20 text-right">{formatAge(r.lastSeenAt)}</span>
                      </div>
                    );
                  })}
                </div>
              </Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function formatAge(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)}m 前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h 前`;
  return `${Math.floor(diff / 86400)}d 前`;
}

function ApprovalsPanel() {
  const polling = React.useContext(PollingContext);
  const pendingQ = usePolling(() => api.adminApprovalsPending(), { ...polling, intervalMs: 10_000 });
  const pending = pendingQ.data ?? [];
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const toggle = (id: string) => {
    setSelected((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };
  const toggleAll = () => {
    if (selected.size === pending.length) setSelected(new Set());
    else setSelected(new Set(pending.map((p) => p.id)));
  };

  const doBatch = async (status: 'approved' | 'rejected') => {
    if (busy || selected.size === 0) return;
    if (status === 'rejected' && !(await confirmDialog({ title: `拒绝 ${selected.size} 条工具调用?`, body: 'agent 会收到 user_rejected 错误。', confirmText: '拒绝', danger: true }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.adminApprovalsBatch(Array.from(selected), status);
      const ok = r.filter((x) => x.ok).length;
      const failed = r.length - ok;
      setMsg(`${status === 'approved' ? '批准' : '拒绝'} ${ok} 条${failed > 0 ? `（${failed} 条失败）` : ''}`);
      setSelected(new Set());
      pendingQ.refresh();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  // 按 conversation 聚合，便于 admin 一眼看到"哪个对话憋了 5 个 image_generate"
  const byConv = new Map<string, typeof pending>();
  for (const p of pending) {
    const list = byConv.get(p.conversationId) ?? [];
    list.push(p);
    byConv.set(p.conversationId, list);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-600">
            {pending.length === 0 ? '当前无待审批工具调用' : `${pending.length} 条待审批 · ${byConv.size} 个对话`}
          </span>
          {selected.size > 0 && <span className="text-xs text-claude-orange">已选 {selected.size} 条</span>}
          <FreshnessIndicator lastUpdatedAt={pendingQ.lastUpdatedAt} loading={pendingQ.loading} />
        </div>
        <div className="flex items-center gap-2">
          {msg && <span className="text-xs text-ink-600">{msg}</span>}
          <button
            onClick={() => doBatch('approved')}
            disabled={busy || selected.size === 0}
            className="bg-green-600 text-white text-sm px-3 py-1.5 rounded hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            批准 ({selected.size})
          </button>
          <button
            onClick={() => doBatch('rejected')}
            disabled={busy || selected.size === 0}
            className="border border-red-300 text-red-700 text-sm px-3 py-1.5 rounded hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            拒绝 ({selected.size})
          </button>
        </div>
      </div>

      {pending.length === 0 ? (
        <Empty hint="所有工具调用都已批准或对话里没有需要审批的工具" />
      ) : (
        <div className="space-y-4">
          {Array.from(byConv.entries()).map(([convId, items]) => (
            <Panel
              key={convId}
              title={`对话 ${convId.slice(0, 8)}… · ${items.length} 条`}
              right={
                <button
                  onClick={() => {
                    const allSelected = items.every((it) => selected.has(it.id));
                    setSelected((s) => {
                      const next = new Set(s);
                      for (const it of items) (allSelected ? next.delete(it.id) : next.add(it.id));
                      return next;
                    });
                  }}
                  className="text-xs text-ink-600 hover:underline"
                >
                  {items.every((it) => selected.has(it.id)) ? '取消选择本组' : '选中本组'}
                </button>
              }
            >
              <div className="space-y-2">
                {items.map((it) => {
                  const isSelected = selected.has(it.id);
                  const ageMs = Date.now() - new Date(it.createdAt).getTime();
                  const ageLabel = ageMs < 60_000 ? '<1m' : ageMs < 3_600_000 ? `${Math.floor(ageMs / 60_000)}m` : `${Math.floor(ageMs / 3_600_000)}h`;
                  const expiresInMs = new Date(it.expiresAt).getTime() - Date.now();
                  const expiresSoon = expiresInMs < 60_000;
                  return (
                    <div
                      key={it.id}
                      className={`border rounded p-3 transition-colors cursor-pointer ${isSelected ? 'border-claude-orange bg-cream-50' : 'border-ink-100 hover:bg-cream-50'}`}
                      onClick={() => toggle(it.id)}
                    >
                      <div className="flex items-start justify-between mb-1.5">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggle(it.id)}
                            onClick={(e) => e.stopPropagation()}
                            className="accent-claude-orange"
                          />
                          <span className="font-mono text-xs font-medium bg-ink-100 px-1.5 py-0.5 rounded">{it.toolName}</span>
                          <span className="text-xs text-ink-500">等待 {ageLabel}</span>
                          {expiresSoon && <span className="text-xs text-red-600 font-medium">即将过期</span>}
                        </div>
                        <span className="text-xs text-ink-400 font-mono">{it.id.slice(0, 8)}…</span>
                      </div>
                      {it.reason && (
                        <div className="text-xs text-ink-600 mb-1">{it.reason}</div>
                      )}
                      <pre className="text-[11px] font-mono bg-ink-50 text-ink-700 p-2 rounded overflow-x-auto max-h-24">{JSON.stringify(it.input, null, 2)}</pre>
                    </div>
                  );
                })}
              </div>
            </Panel>
          ))}
          {pending.length > 1 && (
            <button onClick={toggleAll} className="text-xs text-claude-orange hover:underline">
              {selected.size === pending.length ? '全部取消选择' : '全选所有 pending'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function NoisyAndSilencesPanel({ noisy, onChanged }: { noisy: any[]; onChanged: () => void }) {
  const polling = React.useContext(PollingContext);
  const silencesQ = usePolling(() => api.adminAlertSilences(), polling);
  const silences = silencesQ.data ?? [];
  const silencedSet = new Set(silences.map((s) => s.dedupeKey));

  const silenceFor = async (dedupeKey: string, hours: number) => {
    await api.adminAlertSilence({ dedupeKey, durationMinutes: hours * 60, reason: `manual ${hours}h` });
    silencesQ.refresh();
    onChanged();
  };
  const unsilence = async (dedupeKey: string) => {
    await api.adminAlertUnsilence(dedupeKey);
    silencesQ.refresh();
    onChanged();
  };

  return (
    <>
      <Panel title="最近 7 天最噪 (top 10 dedupeKey)">
        {noisy.length === 0 ? <Empty /> : (
          <table className="w-full text-sm">
            <thead className="text-left text-ink-600 text-sm uppercase">
              <tr>
                <th className="py-2 px-3">Dedupe Key</th>
                <th className="py-2 px-3">Severity</th>
                <th className="py-2 px-3 text-right">总触发</th>
                <th className="py-2 px-3 text-right">已发</th>
                <th className="py-2 px-3 text-right">被静默</th>
                <th className="py-2 px-3"></th>
              </tr>
            </thead>
            <tbody>
              {noisy.map((r, i) => {
                const isSilenced = silencedSet.has(r.dedupeKey);
                return (
                  <tr key={i} className="border-t border-ink-100">
                    <td className="py-2 px-3 font-mono text-xs">{r.dedupeKey}</td>
                    <td className="py-2 px-3"><SeverityBadge severity={r.severity} /></td>
                    <td className="py-2 px-3 text-right">{r.total}</td>
                    <td className="py-2 px-3 text-right">{r.delivered}</td>
                    <td className="py-2 px-3 text-right text-ink-500">{r.deduped}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {isSilenced ? (
                        <button onClick={() => unsilence(r.dedupeKey)} className="text-xs text-claude-orange hover:underline">
                          取消静默
                        </button>
                      ) : (
                        <>
                          <button onClick={() => silenceFor(r.dedupeKey, 1)} className="text-xs text-ink-600 hover:underline mr-2">静默 1h</button>
                          <button onClick={() => silenceFor(r.dedupeKey, 24)} className="text-xs text-ink-600 hover:underline">静默 24h</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      {silences.length > 0 && (
        <Panel title={`当前静默中 (${silences.length})`}>
          <table className="w-full text-sm">
            <thead className="text-left text-ink-600 text-sm uppercase">
              <tr>
                <th className="py-2 px-3">Dedupe Key</th>
                <th className="py-2 px-3">原因</th>
                <th className="py-2 px-3">到期</th>
                <th className="py-2 px-3"></th>
              </tr>
            </thead>
            <tbody>
              {silences.map((s) => (
                <tr key={s.dedupeKey} className="border-t border-ink-100">
                  <td className="py-2 px-3 font-mono text-xs">{s.dedupeKey}</td>
                  <td className="py-2 px-3 text-xs">{s.reason ?? '—'}</td>
                  <td className="py-2 px-3 text-xs text-ink-500">{new Date(s.expiresAt).toLocaleString()}</td>
                  <td className="py-2 px-3 text-right">
                    <button onClick={() => unsilence(s.dedupeKey)} className="text-xs text-claude-orange hover:underline">
                      取消
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </>
  );
}

function RecommendButton({ tenantId, onApply }: { tenantId: string; onApply: (soft: number, hard: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!tenantId || !/^[0-9a-f-]{36}$/i.test(tenantId)) return null;

  const recommend = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.adminRecommendBudget(tenantId, 90);
      setRec(r);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2 text-sm">
      <button onClick={recommend} disabled={busy} className="border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-100 disabled:opacity-50">
        {busy ? '分析中…' : '推荐预算'}
      </button>
      {err && <span className="text-xs text-red-600">{err}</span>}
      {rec && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-ink-600">建议 soft ${rec.softCapUsd} / hard ${rec.hardCapUsd}</span>
          <span className={`px-1.5 py-0.5 rounded ${
            rec.confidence === 'high' ? 'bg-green-100 text-green-700' :
            rec.confidence === 'medium' ? 'bg-amber-100 text-amber-700' :
            'bg-ink-100 text-ink-600'
          }`}>
            置信度 {rec.confidence} · {rec.sampleDays}d 样本
          </span>
          <button onClick={() => onApply(rec.softCapUsd, rec.hardCapUsd)} className="text-claude-orange hover:underline">
            应用 →
          </button>
        </div>
      )}
    </div>
  );
}

function TenantTrend({ tenantId, softCapUsd }: { tenantId: string; softCapUsd: number }) {
  const [series, setSeries] = useState<any[] | null>(null);
  const [days, setDays] = useState(14);

  useEffect(() => {
    setSeries(null);
    api.adminDailyCost(days, tenantId).then((d) => setSeries(d.series));
  }, [tenantId, days]);

  // 把每日 actualUsd 各 tier 加总 + 累计到当月（用于和 softCap 对比）
  const data = (series ?? []).map((s, i, arr) => {
    const total = s.actualUsd.haiku + s.actualUsd.sonnet + s.actualUsd.opus;
    const cumulative = arr.slice(0, i + 1).reduce((acc, x) => acc + x.actualUsd.haiku + x.actualUsd.sonnet + x.actualUsd.opus, 0);
    return { day: s.day, total: +total.toFixed(4), cumulative: +cumulative.toFixed(4) };
  });

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <div className="text-xs text-ink-600">
          租户 <span className="font-mono">{tenantId.slice(0, 8)}…</span> 的成本趋势
        </div>
        <select
          value={days}
          onChange={(e) => setDays(parseInt(e.target.value, 10))}
          className="text-xs border border-ink-200 rounded px-2 py-0.5 bg-white"
        >
          <option value={7}>最近 7 天</option>
          <option value={14}>最近 14 天</option>
          <option value={30}>最近 30 天</option>
        </select>
      </div>
      {series === null ? (
        <div className="text-xs text-ink-400 py-6 text-center">载入中…</div>
      ) : data.length === 0 ? (
        <div className="text-xs text-ink-400 py-6 text-center">该租户最近 {days} 天没有 LLM 调用</div>
      ) : (
        <TenantTrendChart data={data} softCapUsd={softCapUsd} />
      )}
    </div>
  );
}

function SpendBar({ spent, soft, hard }: { spent: number; soft: number; hard: number | null }) {
  const cap = hard ?? soft * 1.5;
  const pct = Math.min(100, (spent / cap) * 100);
  const softPct = Math.min(100, (soft / cap) * 100);
  const overSoft = spent >= soft;
  const overHard = hard != null && spent >= hard;
  return (
    <div>
      <div className="relative h-2 bg-ink-100 rounded overflow-hidden">
        <div
          className="absolute top-0 left-0 h-full transition-all"
          style={{
            width: `${pct}%`,
            background: overHard ? '#dc2626' : overSoft ? '#d97706' : '#10b981',
          }}
        />
        {/* soft 阈值线 */}
        <div className="absolute top-0 h-full w-px bg-ink-700/40" style={{ left: `${softPct}%` }} />
      </div>
      <div className="mt-1 flex items-center justify-between text-[10px] text-ink-500">
        <span>${spent.toFixed(2)} / ${cap.toFixed(0)}</span>
        {overHard && <span className="text-red-600 font-medium">HARD CAP — 停服</span>}
        {!overHard && overSoft && <span className="text-amber-600 font-medium">SOFT — 强降 Haiku</span>}
      </div>
    </div>
  );
}

// ───── 告警面板 ─────

function AlertsPanel() {
  const polling = React.useContext(PollingContext);
  const [sev, setSev] = useState<string>('');
  const [testStatus, setTestStatus] = useState<string | null>(null);

  const historyQ = usePolling(
    () => api.adminAlertHistory(100, sev || undefined),
    { ...polling, deps: [sev] },
  );
  const noisyQ = usePolling(() => api.adminAlertNoisiest(7, 10), polling);
  const history = historyQ.data ?? [];
  const noisy = noisyQ.data?.items ?? [];

  const sendTest = async () => {
    setTestStatus('sending...');
    try {
      await api.adminAlertTest('info');
      setTestStatus('sent ✓');
      historyQ.refresh();
    } catch (e: any) {
      setTestStatus(e.message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <label className="text-sm text-ink-600">Severity</label>
          <select value={sev} onChange={(e) => setSev(e.target.value)} className="text-sm border border-ink-200 rounded px-2 py-1 bg-white">
            <option value="">All</option>
            <option value="info">info</option>
            <option value="warning">warning</option>
            <option value="critical">critical</option>
          </select>
          <FreshnessIndicator lastUpdatedAt={historyQ.lastUpdatedAt} loading={historyQ.loading} />
        </div>
        <button onClick={sendTest} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-100">
          {testStatus ?? 'Send smoke test alert'}
        </button>
      </div>

      <NoisyAndSilencesPanel noisy={noisy} onChanged={() => { noisyQ.refresh(); historyQ.refresh(); }} />

      <Panel title="历史（最近 100 条）">
        {history.length === 0 ? <Empty /> : (
          <div className="space-y-2 max-h-[500px] overflow-y-auto">
            {history.map((r) => (
              <AlertRow key={r.id} row={r} onRedelivered={historyQ.refresh} />
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

// ───── shared ─────

function ABCell({ label, count, color }: { label: string; count: number; color: string }) {
  return (
    <div className={`rounded-lg p-3 ${color}`}>
      <div className="text-xs opacity-80">{label}</div>
      <div className="text-2xl font-semibold mt-1">{count.toLocaleString()}</div>
    </div>
  );
}

function Card({ label, value, accent }: { label: string; value: string; accent?: 'green' }) {
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4">
      <div className="text-xs text-ink-500">{label}</div>
      <div className={`text-2xl font-semibold mt-1 ${accent === 'green' ? 'text-green-700' : 'text-ink-900'}`}>{value}</div>
    </div>
  );
}

function Panel({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="border border-ink-100 bg-white rounded-lg">
      <div className="px-4 py-3 border-b border-ink-100 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink-900">{title}</h2>
        {right}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function Empty({ hint }: { hint?: string }) {
  return <div className="py-8 text-center text-sm text-ink-500">{hint ?? '暂无数据'}</div>;
}

function AlertRow({ row, onRedelivered }: { row: any; onRedelivered: () => void }) {
  const [busy, setBusy] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const redeliver = async () => {
    if (busy) return;
    setBusy(true);
    setResultMsg(null);
    try {
      const r = await api.adminAlertRedeliver(row.id);
      setResultMsg(r.sent ? '重发成功 ✓' : `失败: ${r.reason ?? 'unknown'}`);
      onRedelivered();
    } catch (e: any) {
      setResultMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const canRedeliver = !row.deduped && row.sinks?.length > 0 && row.sinks[0] !== 'log';

  return (
    <div className="border border-ink-100 rounded p-3 text-sm">
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-2">
          <SeverityBadge severity={row.severity} />
          <span className="font-medium">{row.title}</span>
        </div>
        <div className="flex items-center gap-3">
          {canRedeliver && (
            <button
              onClick={redeliver}
              disabled={busy}
              className="text-xs text-claude-orange hover:underline disabled:opacity-50"
            >
              {busy ? '发送中…' : '重发'}
            </button>
          )}
          <span className="text-xs text-ink-500">{new Date(row.createdAt).toLocaleString()}</span>
        </div>
      </div>
      <div className="text-ink-700 text-xs whitespace-pre-wrap">{row.body}</div>
      <div className="mt-1 text-xs text-ink-500 flex items-center gap-2">
        <span className="font-mono">{row.dedupeKey}</span> · sinks: {row.sinks.join(', ') || 'none'}
        {row.deduped && <span className="text-amber-600">· DEDUPED</span>}
        {!row.sent && !row.deduped && <span className="text-red-600">· NOT_SENT</span>}
        {resultMsg && <span className="text-claude-orange">· {resultMsg}</span>}
      </div>
    </div>
  );
}

function SeverityBadge({ severity }: { severity: string }) {
  const cfg: any = {
    info: { bg: '#dbeafe', fg: '#1e40af' },
    warning: { bg: '#fef3c7', fg: '#92400e' },
    critical: { bg: '#fee2e2', fg: '#991b1b' },
  };
  const c = cfg[severity] ?? cfg.info;
  return <span className="text-xs px-1.5 py-0.5 rounded font-medium" style={{ background: c.bg, color: c.fg }}>{severity}</span>;
}
