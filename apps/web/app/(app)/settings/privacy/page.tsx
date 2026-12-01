'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { request } from '@/lib/api';
import { fmtDateTime } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { confirmDialog } from '@/components/ui/confirm-dialog';

// ─────────────── API types ───────────────

interface ExportItem {
  id: string;
  kind: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  canDownload: boolean;
  errorMsg: string | null;
}

interface SummaryResp {
  pendingDeletion: {
    id: string;
    status: string;
    createdAt: string;
    coolOffUntil: string;
  } | null;
  lastExport: {
    id: string;
    status: string;
    createdAt: string;
    expiresAt: string | null;
  } | null;
  exportCount: number;
  deletionHistory: Array<{
    id: string;
    status: string;
    createdAt: string;
    finishedAt: string | null;
  }>;
  coolOffDays: number;
}

const privacyApi = {
  summary: () => request<SummaryResp>('/dsar/self/summary'),
  listExports: () =>
    request<{ items: ExportItem[]; total: number }>('/dsar/self/exports?limit=50'),
  requestExport: (note?: string) =>
    request<{ id: string; status: string; etaSeconds: number; message: string }>(
      '/dsar/self/export',
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
  getDownloadUrl: (id: string) =>
    request<{ url: string; expiresAt: string; mimeType: string }>(
      `/dsar/self/exports/${id}/download`,
    ),
  requestDeletion: (confirm: string, reason?: string) =>
    request<{
      id: string;
      status: string;
      coolOffUntil: string;
      coolOffDays: number;
      message: string;
    }>('/dsar/self/delete-account', {
      method: 'POST',
      body: JSON.stringify({ confirm, reason }),
    }),
  cancelDeletion: (id: string, reason: string) =>
    request<{ cancelled: boolean; id: string }>(
      `/dsar/self/delete-account/cancel/${id}`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    ),
};

// ─────────────── Page shell ───────────────

export default function PrivacyPage() {
  return (
    <Suspense
      fallback={
        <div className="px-10 py-12 max-w-4xl mx-auto text-sm text-ink-400">
          加载中…
        </div>
      }
    >
      <PrivacyInner />
    </Suspense>
  );
}

function PrivacyInner() {
  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-4xl mx-auto">
      <header className="mb-10">
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">隐私与数据</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          根据 GDPR / CCPA / PIPL 的规定，你随时可以下载或注销你的全部数据。
          所有请求都将被记录在审计日志中。
        </p>
      </header>

      <ExportSection />
      <div className="h-10" />
      <DeletionSection />
    </main>
  );
}

// ─────────────── Export section ───────────────

function ExportSection() {
  const [items, setItems] = useState<ExportItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await privacyApi.listExports();
      setItems(r.items);
    } catch (e: any) {
      toast.error(e.message ?? '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    // 有 processing / requested 的任务时轮询
    const t = window.setInterval(() => {
      setItems((prev) => {
        if (prev.some((p) => ['requested', 'processing'].includes(p.status))) {
          refresh();
        }
        return prev;
      });
    }, 5_000);
    return () => window.clearInterval(t);
  }, [refresh]);

  const onRequest = async () => {
    setSubmitting(true);
    try {
      const r = await privacyApi.requestExport();
      toast.success(r.message);
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? '请求失败');
    } finally {
      setSubmitting(false);
    }
  };

  const onDownload = async (it: ExportItem) => {
    try {
      const r = await privacyApi.getDownloadUrl(it.id);
      // 触发浏览器跳转下载（签名 URL，直读 storage）
      window.open(r.url, '_blank', 'noopener');
    } catch (e: any) {
      toast.error(e.message ?? '获取下载链接失败');
    }
  };

  return (
    <section
      aria-labelledby="export-h"
      className="bg-white border border-cream-400 rounded-2xl p-6"
    >
      <div className="flex items-start justify-between mb-5">
        <div>
          <h2 id="export-h" className="font-serif text-xl text-ink-900">
            数据导出
          </h2>
          <p className="text-xs text-ink-500 mt-1">
            打包你的全部账户数据为 JSON 文件，下载链接 7 天内有效。
            <br />
            24 小时内最多发起 3 次请求。
          </p>
        </div>
        <button
          type="button"
          onClick={onRequest}
          disabled={submitting}
          className="px-4 py-2 bg-claude-orange hover:bg-claude-orange/90 disabled:opacity-50 text-white text-sm rounded-lg shadow-soft transition"
        >
          {submitting ? '提交中…' : '请求一份新导出'}
        </button>
      </div>

      {loading ? (
        <div className="py-8 text-center text-sm text-ink-400">加载历史…</div>
      ) : items.length === 0 ? (
        <div className="py-10 text-center text-sm text-ink-400 bg-cream-50 rounded-xl">
          还没有导出记录。点击上方按钮请求第一份。
        </div>
      ) : (
        <div className="border border-cream-300 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-cream-100 text-left text-xs uppercase tracking-wider text-ink-600">
              <tr>
                <th className="py-2.5 px-4">请求时间</th>
                <th className="py-2.5 px-4">状态</th>
                <th className="py-2.5 px-4">过期时间</th>
                <th className="py-2.5 px-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it, i) => (
                <tr
                  key={it.id}
                  className={i < items.length - 1 ? 'border-b border-cream-200' : ''}
                >
                  <td className="py-3 px-4 text-ink-700">
                    {fmtDateTime(it.createdAt)}
                  </td>
                  <td className="py-3 px-4">
                    <StatusPill status={it.status} expired={it.expired} />
                  </td>
                  <td className="py-3 px-4 text-xs text-ink-500">
                    {it.expiresAt ? fmtDateTime(it.expiresAt) : '—'}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {it.canDownload ? (
                      <button
                        type="button"
                        onClick={() => onDownload(it)}
                        className="text-xs text-claude-orange hover:underline font-medium"
                      >
                        下载
                      </button>
                    ) : it.errorMsg ? (
                      <span className="text-xs text-red-600" title={it.errorMsg}>
                        失败
                      </span>
                    ) : ['requested', 'processing'].includes(it.status) ? (
                      <span className="text-xs text-ink-400 inline-flex items-center gap-1.5">
                        <Spinner /> 处理中
                      </span>
                    ) : (
                      <span className="text-xs text-ink-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ─────────────── Deletion section ───────────────

function DeletionSection() {
  const [summary, setSummary] = useState<SummaryResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmText, setConfirmText] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await privacyApi.summary();
      setSummary(r);
    } catch (e: any) {
      toast.error(e.message ?? '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const hasPending = !!summary?.pendingDeletion;

  const onRequestDelete = async () => {
    if (confirmText !== 'DELETE MY ACCOUNT' && confirmText !== '注销我的账户') {
      toast.error('请准确输入 DELETE MY ACCOUNT 以确认');
      return;
    }
    const ok = await confirmDialog({
      title: '提交账户注销申请？',
      body: `此请求将在 ${summary?.coolOffDays ?? 7} 天后由合规团队执行。冷静期内你可以登录本页撤回。`,
      confirmText: '提交申请',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    setSubmitting(true);
    try {
      const r = await privacyApi.requestDeletion(confirmText, reason);
      toast.success(r.message);
      setConfirmText('');
      setReason('');
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? '提交失败');
    } finally {
      setSubmitting(false);
    }
  };

  const onCancel = async () => {
    if (!summary?.pendingDeletion) return;
    const ok = await confirmDialog({
      title: '撤回注销申请？',
      body: '撤回后你的账户将恢复正常使用。',
      confirmText: '撤回',
      cancelText: '保留',
    });
    if (!ok) return;
    try {
      await privacyApi.cancelDeletion(summary.pendingDeletion.id, '用户主动撤回');
      toast.success('已撤回注销申请');
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? '撤回失败');
    }
  };

  if (loading) {
    return (
      <section className="bg-white border border-cream-400 rounded-2xl p-6 text-sm text-ink-400">
        加载中…
      </section>
    );
  }

  return (
    <section
      aria-labelledby="delete-h"
      className="bg-white border border-red-200 rounded-2xl p-6"
    >
      <div className="mb-5">
        <h2 id="delete-h" className="font-serif text-xl text-ink-900">
          账户注销
        </h2>
        <p className="text-xs text-ink-500 mt-1">
          注销将永久删除你的对话、记忆、生成图片等业务数据。审计日志会保留但匿名化。
        </p>
      </div>

      {/* 7-day cool-off warning */}
      <div className="mb-5 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl flex gap-3">
        <span aria-hidden className="text-amber-600 text-lg leading-none mt-0.5">
          !
        </span>
        <div className="text-xs text-amber-900 leading-relaxed">
          <strong className="font-semibold">7 天冷静期：</strong>
          提交后我们会在 {summary?.coolOffDays ?? 7} 天后执行硬删除。期间你可以随时登录本页撤回申请。
          这段时间你的账户仍可正常使用。
        </div>
      </div>

      {hasPending && summary?.pendingDeletion ? (
        <PendingDeletionPanel
          pending={summary.pendingDeletion}
          onCancel={onCancel}
        />
      ) : (
        <DeletionForm
          confirmText={confirmText}
          setConfirmText={setConfirmText}
          reason={reason}
          setReason={setReason}
          submitting={submitting}
          onSubmit={onRequestDelete}
        />
      )}

      {summary && summary.deletionHistory.length > 0 && (
        <div className="mt-6 pt-5 border-t border-cream-200">
          <h3 className="font-serif text-sm text-ink-700 mb-2">历史申请</h3>
          <ul className="space-y-1.5">
            {summary.deletionHistory.map((h) => (
              <li
                key={h.id}
                className="flex items-center gap-3 text-xs text-ink-500"
              >
                <StatusPill status={h.status} expired={false} />
                <span>{fmtDateTime(h.createdAt)}</span>
                {h.finishedAt && (
                  <span className="text-ink-400">
                    · 完成于 {fmtDateTime(h.finishedAt)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PendingDeletionPanel({
  pending,
  onCancel,
}: {
  pending: NonNullable<SummaryResp['pendingDeletion']>;
  onCancel: () => void;
}) {
  const daysLeft = Math.max(
    0,
    Math.ceil((new Date(pending.coolOffUntil).getTime() - Date.now()) / 86_400_000),
  );
  return (
    <div className="px-4 py-4 bg-red-50 border border-red-200 rounded-xl">
      <div className="text-sm text-red-900 font-medium mb-1">
        注销申请已提交
      </div>
      <div className="text-xs text-red-800 leading-relaxed">
        申请时间：{fmtDateTime(pending.createdAt)}
        <br />
        预计执行：{fmtDateTime(pending.coolOffUntil)}（还剩 {daysLeft} 天）
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="mt-3 px-3 py-1.5 bg-white border border-red-300 hover:bg-red-100 text-red-700 text-xs rounded-md transition"
      >
        撤回申请
      </button>
    </div>
  );
}

function DeletionForm({
  confirmText,
  setConfirmText,
  reason,
  setReason,
  submitting,
  onSubmit,
}: {
  confirmText: string;
  setConfirmText: (s: string) => void;
  reason: string;
  setReason: (s: string) => void;
  submitting: boolean;
  onSubmit: () => void;
}) {
  const matched =
    confirmText === 'DELETE MY ACCOUNT' || confirmText === '注销我的账户';
  return (
    <div className="space-y-3">
      <div>
        <label
          htmlFor="confirm-input"
          className="block text-xs text-ink-700 mb-1.5"
        >
          请输入 <code className="font-mono bg-cream-100 px-1 rounded">DELETE MY ACCOUNT</code> 以确认
        </label>
        <input
          id="confirm-input"
          type="text"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          placeholder="DELETE MY ACCOUNT"
          className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm font-mono focus:outline-none focus:border-red-500"
        />
      </div>
      <div>
        <label
          htmlFor="reason-input"
          className="block text-xs text-ink-700 mb-1.5"
        >
          离开的原因（可选）
        </label>
        <textarea
          id="reason-input"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={500}
          placeholder="告诉我们你为什么离开,帮助我们改进产品"
          className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm focus:outline-none focus:border-claude-orange"
        />
      </div>
      <button
        type="button"
        onClick={onSubmit}
        disabled={!matched || submitting}
        className="w-full px-4 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm rounded-lg transition font-medium"
      >
        {submitting ? '提交中…' : '提交注销申请'}
      </button>
    </div>
  );
}

// ─────────────── Shared bits ───────────────

function StatusPill({ status, expired }: { status: string; expired: boolean }) {
  const map: Record<string, string> = {
    requested: 'bg-cream-200 text-ink-700',
    processing: 'bg-blue-100 text-blue-700',
    ready: expired
      ? 'bg-cream-200 text-ink-500'
      : 'bg-emerald-100 text-emerald-700',
    expired: 'bg-cream-200 text-ink-500',
    done: 'bg-ink-100 text-ink-700',
  };
  const label: Record<string, string> = {
    requested: '排队中',
    processing: '处理中',
    ready: expired ? '已过期' : '可下载',
    expired: '已过期',
    done: '已完成',
  };
  return (
    <span
      className={`inline-block text-xs px-2 py-0.5 rounded font-medium ${
        map[status] ?? 'bg-cream-200 text-ink-600'
      }`}
    >
      {label[status] ?? status}
    </span>
  );
}

function Spinner() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      className="animate-spin"
      aria-hidden
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="3"
        fill="none"
        strokeDasharray="60"
        strokeDashoffset="20"
        strokeLinecap="round"
      />
    </svg>
  );
}
