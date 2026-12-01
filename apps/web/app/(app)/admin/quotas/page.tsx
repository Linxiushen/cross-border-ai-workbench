'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/**
 * /admin/quotas — operator view for per-tenant per-tool quota policies.
 *
 * Two stacked tables:
 *   • Policies   ToolQuotaPolicy — windowSeconds / maxCalls per (tenant, target)
 *   • Violations QuotaViolation  — recent denied attempts, with stats roll-up
 *
 * Admin-only on the backend (JwtAuthGuard + AdminGuard via allow-list emails).
 * Non-admin users get a 403 from the API and we render the empty state.
 */

type Policy = {
  id: string;
  tenantId: string;
  target: string;
  windowSeconds: number;
  maxCalls: number;
  currentWindow: { start?: number; count?: number } | null;
  createdAt: string;
  updatedAt: string;
};

type Violation = {
  id: string;
  tenantId: string;
  target: string;
  deniedAt: string;
  attemptCount: number;
};

type Stat = { target: string; attempts: number };

const TARGET_PRESETS: { id: string; label: string }[] = [
  { id: 'agent.converse', label: 'agent.converse' },
  { id: 'image.create', label: 'image.create' },
  { id: 'opportunity.createScan', label: 'opportunity.createScan' },
];

export default function QuotaAdminPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <QuotaAdminInner />
    </Suspense>
  );
}

function QuotaAdminInner() {
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [violations, setViolations] = useState<Violation[]>([]);
  const [stats, setStats] = useState<Stat[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [filter, setFilter] = useState<{ tenantId: string; target: string }>({
    tenantId: '',
    target: '',
  });

  // create / edit form
  const [draft, setDraft] = useState<{
    tenantId: string;
    target: string;
    windowSeconds: number;
    maxCalls: number;
  }>({ tenantId: '', target: TARGET_PRESETS[0].id, windowSeconds: 60, maxCalls: 30 });

  const apiHeaders = useMemo(() => {
    const token = getToken();
    if (!token) return null;
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };
  }, []);

  const load = useCallback(async () => {
    if (!apiHeaders) return;
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (filter.tenantId) qp.set('tenantId', filter.tenantId);
      if (filter.target) qp.set('target', filter.target);
      const qs = qp.toString();
      const [pRes, vRes, sRes] = await Promise.all([
        fetch(`/api/v1/admin/quotas/policies${qs ? `?${qs}` : ''}`, { headers: apiHeaders }),
        fetch(`/api/v1/admin/quotas/violations${qs ? `?${qs}` : ''}`, { headers: apiHeaders }),
        fetch('/api/v1/admin/quotas/violations/stats?hours=24', { headers: apiHeaders }),
      ]);
      if (pRes.status === 403 || vRes.status === 403) {
        setForbidden(true);
        return;
      }
      setPolicies(pRes.ok ? await pRes.json() : []);
      setViolations(vRes.ok ? await vRes.json() : []);
      setStats(sRes.ok ? await sRes.json() : []);
    } catch (e: any) {
      toast.error(e?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, [apiHeaders, filter.tenantId, filter.target]);

  useEffect(() => {
    load();
  }, [load]);

  const handleUpsert = async () => {
    if (!apiHeaders) {
      toast.error('请先登录');
      return;
    }
    if (!draft.tenantId.trim() || !draft.target.trim()) {
      toast.error('Tenant ID 与 Target 必填');
      return;
    }
    if (draft.windowSeconds <= 0 || draft.maxCalls <= 0) {
      toast.error('窗口长度和上限必须大于 0');
      return;
    }
    try {
      const res = await fetch('/api/v1/admin/quotas/policies', {
        method: 'POST',
        headers: apiHeaders,
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const txt = await res.text();
        toast.error(`保存失败: ${txt.slice(0, 120)}`);
        return;
      }
      toast.success('策略已保存');
      setDraft({ ...draft, tenantId: '' });
      await load();
    } catch (e: any) {
      toast.error(e?.message || '保存失败');
    }
  };

  const handleReset = async (id: string) => {
    if (!apiHeaders) return;
    const res = await fetch(`/api/v1/admin/quotas/policies/${id}/reset`, {
      method: 'POST',
      headers: apiHeaders,
    });
    if (res.ok) {
      toast.success('当前窗口已清零');
      await load();
    } else {
      toast.error('清零失败');
    }
  };

  const handleDelete = async (id: string) => {
    if (!apiHeaders) return;
    if (!window.confirm('确认删除该策略？删除后该 target 在此租户将恢复无限制。')) return;
    const res = await fetch(`/api/v1/admin/quotas/policies/${id}`, {
      method: 'DELETE',
      headers: apiHeaders,
    });
    if (res.ok) {
      toast.success('策略已删除');
      await load();
    } else {
      toast.error('删除失败');
    }
  };

  if (forbidden) {
    return (
      <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
        <div className="bg-white border border-cream-400 rounded-2xl p-10 text-center">
          <div className="text-4xl mb-3" aria-hidden>⊘</div>
          <h1 className="font-sans text-xl text-ink-900 mb-2 font-semibold">仅限管理员</h1>
          <p className="text-sm text-ink-500">
            你的账号不在 <code className="text-[11px] bg-cream-100 px-1 rounded">ADMIN_EMAILS</code> 白名单中。
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      <header className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Admin · Quotas
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">租户工具限额</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          为每个 MCP 工具或 Agent 端点配置 <code className="text-[11px] bg-cream-100 px-1 rounded">每窗口最大调用次数</code>。
          策略不存在 = 不限制；超额自动 429。
        </p>
      </header>

      {/* filters */}
      <section className="mb-6 flex flex-wrap items-end gap-3 bg-white border border-cream-400 rounded-2xl p-4">
        <Field label="Tenant ID 过滤">
          <input
            value={filter.tenantId}
            onChange={(e) => setFilter((f) => ({ ...f, tenantId: e.target.value }))}
            placeholder="tenant uuid"
            className="px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 w-56 focus:outline-none focus:bg-white focus:shadow-ringClaude"
          />
        </Field>
        <Field label="Target 过滤">
          <input
            value={filter.target}
            onChange={(e) => setFilter((f) => ({ ...f, target: e.target.value }))}
            placeholder="agent.converse"
            className="px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 w-56 focus:outline-none focus:bg-white focus:shadow-ringClaude"
          />
        </Field>
        <button
          onClick={() => load()}
          className="px-3 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
        >
          刷新
        </button>
        <button
          onClick={() => setFilter({ tenantId: '', target: '' })}
          className="px-3 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-400 text-ink-700 text-sm rounded-lg"
        >
          清除
        </button>
      </section>

      {/* create form */}
      <section className="mb-8 bg-white border border-cream-400 rounded-2xl p-5">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">新增 / 覆写策略</h2>
          <span className="text-[11px] text-ink-400">(tenantId, target) 唯一</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <Field label="Tenant ID">
            <input
              value={draft.tenantId}
              onChange={(e) => setDraft((d) => ({ ...d, tenantId: e.target.value }))}
              placeholder="tenant uuid"
              className="px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 w-full focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </Field>
          <Field label="Target">
            <input
              list="quota-target-presets"
              value={draft.target}
              onChange={(e) => setDraft((d) => ({ ...d, target: e.target.value }))}
              placeholder="e.g. agent.converse"
              className="px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 w-full focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
            <datalist id="quota-target-presets">
              {TARGET_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </datalist>
          </Field>
          <Field label="窗口长度 (秒)">
            <input
              type="number"
              min={1}
              value={draft.windowSeconds}
              onChange={(e) =>
                setDraft((d) => ({ ...d, windowSeconds: parseInt(e.target.value || '0', 10) }))
              }
              className="px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 w-full focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </Field>
          <Field label="窗口内最大调用数">
            <input
              type="number"
              min={1}
              value={draft.maxCalls}
              onChange={(e) =>
                setDraft((d) => ({ ...d, maxCalls: parseInt(e.target.value || '0', 10) }))
              }
              className="px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 w-full focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </Field>
          <div className="flex items-end">
            <button
              onClick={handleUpsert}
              className="w-full px-3 py-2 bg-claude-orange hover:bg-claude-600 text-white text-sm rounded-lg font-medium shadow-soft"
            >
              保存策略
            </button>
          </div>
        </div>
      </section>

      {/* policies table */}
      <section className="mb-8">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">当前策略</h2>
          <span className="text-[11px] text-ink-400">{policies.length} 条</span>
        </div>
        <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-cream-100 text-ink-600">
              <tr>
                <Th>Tenant</Th>
                <Th>Target</Th>
                <Th>窗口</Th>
                <Th>上限</Th>
                <Th>当前已用</Th>
                <Th>更新于</Th>
                <Th align="right">操作</Th>
              </tr>
            </thead>
            <tbody>
              {loading && policies.length === 0 ? (
                <tr><td colSpan={7} className="p-8 text-center text-ink-400">加载中...</td></tr>
              ) : policies.length === 0 ? (
                <tr><td colSpan={7} className="p-8 text-center text-ink-400">
                  暂无策略 —— 所有 target 默认放行
                </td></tr>
              ) : (
                policies.map((p) => {
                  const used = p.currentWindow?.count ?? 0;
                  const pct = Math.min(100, Math.round((used / Math.max(1, p.maxCalls)) * 100));
                  return (
                    <tr key={p.id} className="border-t border-cream-200 hover:bg-cream-50">
                      <Td><span className="font-mono text-[10px] text-ink-500">{p.tenantId.slice(0, 8)}…</span></Td>
                      <Td><span className="font-mono text-ink-800">{p.target}</span></Td>
                      <Td>{p.windowSeconds}s</Td>
                      <Td>{p.maxCalls}</Td>
                      <Td>
                        <div className="flex items-center gap-2">
                          <span className="text-ink-700 tabular-nums">{used}/{p.maxCalls}</span>
                          <div className="w-16 h-1 bg-cream-200 rounded-full overflow-hidden">
                            <div
                              className={pct >= 100 ? 'h-full bg-red-500' : pct > 70 ? 'h-full bg-amber-500' : 'h-full bg-claude-orange'}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </Td>
                      <Td>
                        <span className="text-ink-500">
                          {new Date(p.updatedAt).toLocaleString()}
                        </span>
                      </Td>
                      <Td align="right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => handleReset(p.id)}
                            className="px-2 py-1 bg-cream-100 hover:bg-cream-200 border border-cream-400 text-ink-700 text-[11px] rounded"
                            title="将该策略的当前窗口计数清零"
                          >
                            清零
                          </button>
                          <button
                            onClick={() => handleDelete(p.id)}
                            className="px-2 py-1 bg-white hover:bg-red-50 border border-red-200 text-red-700 text-[11px] rounded"
                          >
                            删除
                          </button>
                        </div>
                      </Td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* stats roll-up */}
      <section className="mb-8">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">违规趋势 · 最近 24h</h2>
          <span className="text-[11px] text-ink-400">按 target 聚合</span>
        </div>
        {stats.length === 0 ? (
          <div className="bg-white border border-cream-400 rounded-xl p-6 text-center text-xs text-ink-400">
            最近 24 小时内没有触发限额
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {stats.map((s) => (
              <div key={s.target} className="bg-white border border-cream-400 rounded-xl p-4">
                <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1">
                  {s.target}
                </div>
                <div className="text-2xl font-serif text-ink-900 tabular-nums">{s.attempts}</div>
                <div className="text-[11px] text-ink-500 mt-1">次拒绝</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* violations log */}
      <section className="mb-12">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">违规日志</h2>
          <span className="text-[11px] text-ink-400">{violations.length} 条</span>
        </div>
        <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-cream-100 text-ink-600">
              <tr>
                <Th>时间</Th>
                <Th>Tenant</Th>
                <Th>Target</Th>
                <Th align="right">尝试次数</Th>
              </tr>
            </thead>
            <tbody>
              {violations.length === 0 ? (
                <tr><td colSpan={4} className="p-8 text-center text-ink-400">没有违规记录</td></tr>
              ) : (
                violations.map((v) => (
                  <tr key={v.id} className="border-t border-cream-200 hover:bg-cream-50">
                    <Td><span className="text-ink-500">{new Date(v.deniedAt).toLocaleString()}</span></Td>
                    <Td><span className="font-mono text-[10px] text-ink-500">{v.tenantId.slice(0, 8)}…</span></Td>
                    <Td><span className="font-mono text-ink-800">{v.target}</span></Td>
                    <Td align="right">
                      <span className="inline-flex items-center px-2 py-0.5 bg-red-50 text-red-700 border border-red-200 rounded-full font-medium tabular-nums">
                        {v.attemptCount}
                      </span>
                    </Td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

/* ──────────────── helpers ──────────────── */

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-eyebrow text-ink-500">{label}</span>
      {children}
    </label>
  );
}

function Th({ children, align }: { children: React.ReactNode; align?: 'right' }) {
  return (
    <th
      className={[
        'px-4 py-2 text-[11px] uppercase tracking-eyebrow font-medium border-b border-cream-300',
        align === 'right' ? 'text-right' : 'text-left',
      ].join(' ')}
    >
      {children}
    </th>
  );
}

function Td({ children, align }: { children: React.ReactNode; align?: 'right' }) {
  return (
    <td className={['px-4 py-2', align === 'right' ? 'text-right' : 'text-left'].join(' ')}>
      {children}
    </td>
  );
}

function PageSkeleton() {
  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      <div className="h-8 w-48 bg-cream-200 rounded mb-3 animate-pulse" />
      <div className="h-4 w-96 bg-cream-200 rounded mb-8 animate-pulse" />
      <div className="h-40 bg-cream-100 rounded-2xl animate-pulse" />
    </main>
  );
}
