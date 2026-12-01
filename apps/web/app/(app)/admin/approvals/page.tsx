'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type ApprovalRequest = {
  id: string;
  target: string;
  payloadJson: any;
  requestedById: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  expiresAt: string;
};

export default function AdminApprovalsPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [items, setItems] = useState<ApprovalRequest[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<'pending' | 'history'>('pending');

  const load = useCallback(async () => {
    const r = await fetch(`${API_BASE}/api/v1/approvals/${filter}`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    if (r.ok) {
      const j = await r.json();
      setItems(Array.isArray(j) ? j : j.items ?? []);
    } else {
      setItems([]);
    }
  }, [filter]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (id: string, kind: 'approve' | 'deny') => {
    const reason = kind === 'deny' ? prompt('拒绝原因 (可选)') ?? '' : '';
    setBusy(id);
    const r = await fetch(`${API_BASE}/api/v1/approvals/${id}/${kind}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${getToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason }),
    });
    setBusy(null);
    if (r.ok) {
      toast.success(kind === 'approve' ? '已批准' : '已拒绝');
      load();
    } else {
      toast.error(`${kind === 'approve' ? '批准' : '拒绝'}失败`);
    }
  };

  return (
    <main className="px-6 sm:px-10 py-12 max-w-7xl mx-auto">
      <div className="mb-8 flex items-end justify-between gap-4">
        <div>
          <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
            ADMIN · APPROVALS
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">审批中心</h1>
          <p className="text-sm text-ink-500 mt-2">
            Agent 的破坏性操作 (发布 listing / 发邮件 / 超额扣费 / 删数据) 进入审批队列,人工通过后才执行
          </p>
        </div>
        <div className="flex gap-2" role="tablist">
          <button
            role="tab"
            aria-selected={filter === 'pending'}
            onClick={() => setFilter('pending')}
            className={`px-3 py-1.5 text-xs rounded-full border font-medium ${
              filter === 'pending'
                ? 'bg-ink-900 text-cream-50 border-ink-900'
                : 'bg-white text-ink-600 border-cream-400 hover:bg-cream-50'
            }`}
          >
            待审批
          </button>
          <button
            role="tab"
            aria-selected={filter === 'history'}
            onClick={() => setFilter('history')}
            className={`px-3 py-1.5 text-xs rounded-full border font-medium ${
              filter === 'history'
                ? 'bg-ink-900 text-cream-50 border-ink-900'
                : 'bg-white text-ink-600 border-cream-400 hover:bg-cream-50'
            }`}
          >
            历史
          </button>
        </div>
      </div>

      <section className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        {items === null ? (
          <div className="p-8 text-center text-sm text-ink-400">加载中…</div>
        ) : items.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-cream-100 text-ink-500">
                <tr>
                  <th scope="col" className="text-left px-4 py-2 font-medium">动作</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">请求者</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">payload</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">状态</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">请求时间</th>
                  <th scope="col" className="text-right px-4 py-2 font-medium">action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id} className="border-t border-cream-200">
                    <td className="px-4 py-2 font-mono text-[11px]">{r.target}</td>
                    <td className="px-4 py-2 text-[11px] text-ink-500 font-mono">{r.requestedById.slice(0, 8)}…</td>
                    <td className="px-4 py-2 max-w-xs">
                      <code className="text-[10px] truncate block text-ink-500" title={JSON.stringify(r.payloadJson)}>
                        {JSON.stringify(r.payloadJson).slice(0, 60)}
                      </code>
                    </td>
                    <td className="px-4 py-2">
                      <Badge status={r.status} />
                    </td>
                    <td className="px-4 py-2 text-ink-500 text-[11px]">{new Date(r.requestedAt).toLocaleString()}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {r.status === 'pending' ? (
                        <>
                          <button
                            onClick={() => act(r.id, 'approve')}
                            disabled={busy === r.id}
                            className="px-2 py-1 text-[11px] font-medium rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 mr-1"
                          >
                            ✓ 批准
                          </button>
                          <button
                            onClick={() => act(r.id, 'deny')}
                            disabled={busy === r.id}
                            className="px-2 py-1 text-[11px] font-medium rounded bg-white border border-cream-400 text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            ✕ 拒绝
                          </button>
                        </>
                      ) : (
                        <span className="text-[11px] text-ink-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-12 text-center text-sm text-ink-400">
            {filter === 'pending' ? '当前没有待审批的请求 ✨' : '历史记录为空'}
          </div>
        )}
      </section>
    </main>
  );
}

function Badge({ status }: { status: string }) {
  const tone: Record<string, string> = {
    pending: 'bg-amber-50 text-amber-700 border-amber-200',
    approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    denied: 'bg-red-50 text-red-700 border-red-200',
    expired: 'bg-cream-200 text-ink-500 border-cream-400',
  };
  return (
    <span className={`inline-block text-[10px] px-1.5 py-0.5 rounded border ${tone[status] ?? 'bg-cream-100 text-ink-600'}`}>
      {status}
    </span>
  );
}
