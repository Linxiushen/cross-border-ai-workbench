'use client';

/**
 * BYOK (Bring-Your-Own-Key) settings page.
 *
 * Architecture notes:
 *  - Pure client component — every interaction is a small REST call against
 *    /byok/*. There's no streaming surface here and no SSR benefit (the table
 *    is gated behind login anyway).
 *  - Suspense boundary keeps consistency with the other settings pages even
 *    though the inner component doesn't currently use any sub-Suspense
 *    fetches — when we later add provider-specific "verify model availability"
 *    panels they can stream in without remounting the shell.
 *  - Plaintext keys never appear in the list response; the edit modal shows a
 *    placeholder ("leave blank to keep existing") so the user can rotate
 *    base URL / model name without re-typing the secret.
 */

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { request } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/* ─────────────────────────── types ─────────────────────────── */

type Provider = 'anthropic' | 'openai' | 'deepseek' | 'gemini';
type TestStatus = 'untested' | 'working' | 'failed';

interface ByokRow {
  id: string;
  provider: Provider;
  apiKeyMasked: string;
  baseUrlOverride: string | null;
  modelOverride: string | null;
  enabled: boolean;
  addedById: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastTestedAt: string | null;
  testStatus: TestStatus | null;
}

interface ProviderMeta {
  value: Provider;
  label: string;
  keyPattern: string;
  defaultBaseUrl: string;
}

interface TestResult {
  status: TestStatus;
  provider: Provider;
  message: string;
}

/* ─────────────────────────── shell ─────────────────────────── */

export default function ByokPage() {
  return (
    <Suspense fallback={null}>
      <ByokInner />
    </Suspense>
  );
}

function ByokInner() {
  const [rows, setRows] = useState<ByokRow[]>([]);
  const [providers, setProviders] = useState<ProviderMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<ByokRow | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await request<ByokRow[]>('/byok');
      setRows(list);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '加载失败');
    }
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [list, prov] = await Promise.all([
          request<ByokRow[]>('/byok'),
          request<{ providers: ProviderMeta[] }>('/byok/providers'),
        ]);
        setRows(list);
        setProviders(prov.providers);
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  /** Providers not yet configured — drives the "add" dropdown. */
  const availableProviders = useMemo(() => {
    const used = new Set(rows.map((r) => r.provider));
    return providers.filter((p) => !used.has(p.value));
  }, [rows, providers]);

  const handleTest = useCallback(
    async (row: ByokRow) => {
      setTestingId(row.id);
      try {
        const res = await request<TestResult>(`/byok/${row.id}/test`, { method: 'POST' });
        if (res.status === 'working') {
          toast.success(`${providerLabel(row.provider, providers)} 密钥验证通过`);
        } else {
          toast.error(`验证失败：${res.message}`);
        }
        refresh();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '测试失败');
      } finally {
        setTestingId(null);
      }
    },
    [providers, refresh],
  );

  const handleDelete = useCallback(
    async (row: ByokRow) => {
      if (!confirm(`确认删除 ${providerLabel(row.provider, providers)} 的密钥？`)) return;
      try {
        await request<{ deleted: boolean }>(`/byok/${row.id}`, { method: 'DELETE' });
        toast.success('已删除');
        refresh();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '删除失败');
      }
    },
    [providers, refresh],
  );

  const handleToggle = useCallback(
    async (row: ByokRow) => {
      try {
        await request<ByokRow>(`/byok/${row.id}`, {
          method: 'PUT',
          body: JSON.stringify({ enabled: !row.enabled }),
        });
        toast.success(row.enabled ? '已停用' : '已启用');
        refresh();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '更新失败');
      }
    },
    [refresh],
  );

  return (
    <main className="w-full min-w-0 px-4 py-6 sm:px-7 sm:py-8 lg:px-9 max-w-5xl mx-auto">
      {/* ── header ─────────────────────────────────────────── */}
      <div className="mb-8 flex items-start justify-between gap-6 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Developer · BYOK
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">使用我的 LLM 密钥</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">
            为不同模型供应商配置你自己的 API Key，调用费用将直接计入你在该供应商的账户，
            不再消耗 Neptune 积分。密钥使用 AES-256-GCM 加密存储，明文不会回传到任何接口。
          </p>
        </div>

        <AddProviderButton
          availableProviders={availableProviders}
          onPick={() => setCreateOpen(true)}
          disabledReason={
            availableProviders.length === 0 ? '所有支持的供应商都已配置' : undefined
          }
        />
      </div>

      {/* ── table ──────────────────────────────────────────── */}
      <div className="material-card overflow-x-auto">
        <table className={`w-full text-sm ${rows.length > 0 ? 'min-w-[760px]' : ''}`}>
          {rows.length > 0 && (
          <thead className="bg-cream-100 border-b border-cream-300 whitespace-nowrap">
            <tr className="text-ink-500">
              <th className="text-left px-4 py-3 font-medium">供应商</th>
              <th className="text-left px-4 py-3 font-medium">密钥</th>
              <th className="text-left px-4 py-3 font-medium">Base URL</th>
              <th className="text-left px-4 py-3 font-medium">模型覆盖</th>
              <th className="text-left px-4 py-3 font-medium">状态</th>
              <th className="text-left px-4 py-3 font-medium">上次使用</th>
              <th className="text-right px-4 py-3 font-medium">操作</th>
            </tr>
          </thead>
          )}
          <tbody>
            {loading && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-ink-400">
                  加载中…
                </td>
              </tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center">
                  <div className="text-3xl mb-2 text-ink-300" aria-hidden>
                    ⌬
                  </div>
                  <div className="font-semibold text-base text-ink-700 mb-1">还没有配置任何密钥</div>
                  <div className="text-xs text-ink-500 mb-4">
                    添加自己的 LLM 密钥后，模型调用费用将由供应商直接向你结算
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreateOpen(true)}
                    className="material-button px-4 py-2 bg-ink-900 text-white text-xs rounded-full font-medium hover:bg-ink-800"
                  >
                    添加第一把密钥
                  </button>
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-cream-200 hover:bg-cream-50">
                <td className="px-4 py-2.5 text-ink-800 font-medium">
                  {providerLabel(r.provider, providers)}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-ink-600">{r.apiKeyMasked}</td>
                <td className="px-4 py-2.5 text-xs text-ink-500">
                  {r.baseUrlOverride ?? <span className="text-ink-400">默认</span>}
                </td>
                <td className="px-4 py-2.5 text-xs text-ink-500">
                  {r.modelOverride ?? <span className="text-ink-400">—</span>}
                </td>
                <td className="px-4 py-2.5">
                  <StatusBadge enabled={r.enabled} status={r.testStatus} />
                </td>
                <td className="px-4 py-2.5 text-xs text-ink-500">
                  {r.lastUsedAt ? formatRelative(r.lastUsedAt) : '尚未使用'}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleTest(r)}
                    disabled={testingId === r.id}
                    className="text-xs text-ink-600 hover:text-claude-orange disabled:opacity-40 mr-2.5"
                  >
                    {testingId === r.id ? '测试中…' : '测试'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggle(r)}
                    className="text-xs text-ink-600 hover:text-claude-orange mr-2.5"
                  >
                    {r.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditTarget(r)}
                    className="text-xs text-ink-600 hover:text-claude-orange mr-2.5"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(r)}
                    className="text-xs text-claude-700 hover:text-claude-orange"
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── info panel ─────────────────────────────────────── */}
      <div className="mt-8 bg-cream-200/60 border border-cream-400 rounded-xl p-5 text-sm">
        <p className="font-medium text-ink-800 mb-2">使用提示</p>
        <ul className="text-xs text-ink-600 leading-relaxed space-y-1.5 list-disc pl-4">
          <li>密钥在服务端使用 AES-256-GCM 加密；列表接口只返回前缀脱敏后的字符串。</li>
          <li>未配置或停用时会自动回退到平台默认账户（仍按 Neptune 积分计费）。</li>
          <li>测试按钮调用各供应商的 GET /v1/models 接口验证连通性，不产生费用。</li>
          <li>需要切换地区端点（如 Azure OpenAI、私有代理）时填写 Base URL 覆盖。</li>
        </ul>
      </div>

      {createOpen && (
        <EditModal
          mode="create"
          providers={availableProviders}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      )}
      {editTarget && (
        <EditModal
          mode="update"
          row={editTarget}
          providers={providers}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            setEditTarget(null);
            refresh();
          }}
        />
      )}
    </main>
  );
}

/* ─────────────────────────── edit / create modal ─────────────────────────── */

function EditModal({
  mode,
  row,
  providers,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'update';
  row?: ByokRow;
  providers: ProviderMeta[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [provider, setProvider] = useState<Provider>(
    row?.provider ?? (providers[0]?.value ?? 'anthropic'),
  );
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(row?.baseUrlOverride ?? '');
  const [modelOverride, setModelOverride] = useState(row?.modelOverride ?? '');
  const [submitting, setSubmitting] = useState(false);

  const providerMeta = useMemo(
    () => providers.find((p) => p.value === provider),
    [providers, provider],
  );

  const canSubmit = useMemo(() => {
    if (submitting) return false;
    // Create requires a non-empty key; update can leave the key blank to
    // signal "keep the existing one".
    if (mode === 'create' && apiKey.trim().length < 8) return false;
    if (mode === 'update' && apiKey.length > 0 && apiKey.trim().length < 8) return false;
    return true;
  }, [mode, apiKey, submitting]);

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      if (mode === 'create') {
        const body: Record<string, any> = { provider, apiKey: apiKey.trim() };
        if (baseUrl.trim()) body.baseUrlOverride = baseUrl.trim();
        if (modelOverride.trim()) body.modelOverride = modelOverride.trim();
        await request<ByokRow>('/byok', { method: 'POST', body: JSON.stringify(body) });
        toast.success('密钥已添加');
      } else if (row) {
        const body: Record<string, any> = {};
        if (apiKey.trim().length > 0) body.apiKey = apiKey.trim();
        body.baseUrlOverride = baseUrl.trim() || null;
        body.modelOverride = modelOverride.trim() || null;
        await request<ByokRow>(`/byok/${row.id}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        toast.success('已保存');
      }
      onSaved();
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell title={mode === 'create' ? '添加 LLM 密钥' : '编辑 LLM 密钥'} onClose={onClose}>
      <div className="space-y-5">
        {/* provider */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">供应商</label>
          {mode === 'create' ? (
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as Provider)}
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            >
              {providers.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          ) : (
            <div className="px-3 py-2 bg-cream-100 border border-cream-300 rounded-lg text-sm text-ink-700">
              {providerMeta?.label ?? provider}
            </div>
          )}
        </div>

        {/* api key */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">API Key</label>
          <input
            type="password"
            value={apiKey}
            autoFocus
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              mode === 'update'
                ? '留空表示保留现有密钥'
                : providerMeta?.keyPattern ?? 'sk-…'
            }
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 font-mono placeholder:text-ink-400 placeholder:font-sans focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <p className="text-[11px] text-ink-400 mt-1">
            服务端会使用 AES-256-GCM 加密存储；输入后明文不会出现在任何返回中。
          </p>
        </div>

        {/* base url */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            Base URL <span className="text-ink-400">（可选）</span>
          </label>
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={providerMeta?.defaultBaseUrl ?? 'https://...'}
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 font-mono placeholder:text-ink-400 placeholder:font-sans focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <p className="text-[11px] text-ink-400 mt-1">
            适用于 Azure OpenAI、自建代理或区域级网关等场景。
          </p>
        </div>

        {/* model override */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            模型覆盖 <span className="text-ink-400">（可选）</span>
          </label>
          <input
            type="text"
            value={modelOverride}
            onChange={(e) => setModelOverride(e.target.value)}
            placeholder="例如：claude-sonnet-4-6 或 gpt-4o-2024-11"
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 font-mono placeholder:text-ink-400 placeholder:font-sans focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
        </div>
      </div>

      <div className="mt-6 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 text-sm text-ink-600 hover:text-ink-900"
        >
          取消
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          className="px-4 py-2 bg-claude-orange hover:bg-claude-600 text-white text-sm rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? '保存中…' : mode === 'create' ? '添加' : '保存'}
        </button>
      </div>
    </ModalShell>
  );
}

/* ─────────────────────────── small components ─────────────────────────── */

function AddProviderButton({
  availableProviders,
  onPick,
  disabledReason,
}: {
  availableProviders: ProviderMeta[];
  onPick: () => void;
  disabledReason?: string;
}) {
  const disabled = availableProviders.length === 0;
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={disabled}
      title={disabledReason}
      className="inline-flex items-center gap-1.5 px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium shadow-soft disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <span aria-hidden>＋</span>
      添加密钥
    </button>
  );
}

function ModalShell({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 backdrop-blur-sm px-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="bg-cream-50 border border-cream-400 rounded-2xl shadow-lift w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-cream-300">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="text-ink-400 hover:text-ink-700 text-xl leading-none"
          >
            ×
          </button>
        </div>
        <div className="px-5 py-5">{children}</div>
      </div>
    </div>
  );
}

function StatusBadge({
  enabled,
  status,
}: {
  enabled: boolean;
  status: TestStatus | null;
}) {
  if (!enabled) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-cream-200 text-ink-500 border border-cream-400">
        已停用
      </span>
    );
  }
  if (status === 'working') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
        验证通过
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-red-50 text-red-700 border border-red-200">
        <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
        验证失败
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-amber-50 text-amber-700 border border-amber-200">
      未测试
    </span>
  );
}

/* ─────────────────────────── helpers ─────────────────────────── */

function providerLabel(p: Provider, list: ProviderMeta[]): string {
  return list.find((m) => m.value === p)?.label ?? p;
}

function formatRelative(iso: string): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '—';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}
