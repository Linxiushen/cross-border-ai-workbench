'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { request, ApiError } from '@/lib/api';
import { useToast } from '@/components/ui/toast';

/**
 * Settings → SSO admin
 *
 * Operator-facing CRUD for SsoConfigRow. Lists every configured email domain,
 * lets admins add OIDC rows, manage existing rows, run a connection test,
 * and delete. SAML rows are visible but login is not implemented.
 *
 * Requires the user to be in ADMIN_EMAILS; backend AdminGuard rejects with 403
 * which we surface as a clear empty-state instead of a generic error.
 */

interface SsoRow {
  id: string;
  tenantId: string;
  emailDomain: string;
  protocol: 'saml' | 'oidc';
  issuerUrl: string | null;
  hasMetadataXml: boolean;
  metadataXmlLen: number;
  clientId: string | null;
  hasClientSecret: boolean;
  enabled: boolean;
  jitProvisioning: boolean;
  createdAt: string;
  updatedAt: string;
}

interface TestResult {
  id: string;
  protocol: string;
  emailDomain: string;
  overall: 'ok' | 'warn' | 'fail';
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
  testedAt: string;
}

export default function SsoAdminPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SsoAdmin />
    </Suspense>
  );
}

function PageSkeleton() {
  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-5xl mx-auto">
      <div className="h-8 w-48 bg-cream-200 rounded animate-pulse mb-3" />
      <div className="h-4 w-96 bg-cream-200 rounded animate-pulse" />
    </main>
  );
}

function SsoAdmin() {
  const toast = useToast();
  const [rows, setRows] = useState<SsoRow[] | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  const load = useCallback(async () => {
    try {
      const data = await request<SsoRow[]>('/admin/sso');
      setRows(data);
      setForbidden(false);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setForbidden(true);
        setRows([]);
      } else {
        toast.error(e instanceof Error ? e.message : 'load failed');
        setRows([]);
      }
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const onToggle = async (row: SsoRow) => {
    try {
      const path = row.enabled ? `/admin/sso/${row.id}/disable` : `/admin/sso/${row.id}/enable`;
      const updated = await request<SsoRow>(path, { method: 'PUT' });
      setRows((cur) => cur?.map((r) => (r.id === updated.id ? updated : r)) ?? null);
      toast.success(updated.enabled ? '已启用' : '已停用');
    } catch (e: any) {
      toast.error(e.message ?? 'toggle failed');
    }
  };

  const onDelete = async (row: SsoRow) => {
    if (!confirm(`确认删除 ${row.emailDomain} 的 SSO 配置?`)) return;
    try {
      await request(`/admin/sso/${row.id}`, { method: 'DELETE' });
      setRows((cur) => cur?.filter((r) => r.id !== row.id) ?? null);
      toast.success('已删除');
    } catch (e: any) {
      toast.error(e.message ?? 'delete failed');
    }
  };

  const onTest = async (row: SsoRow) => {
    setTesting(row.id);
    try {
      const r = await request<TestResult>('/admin/sso/test', {
        method: 'POST',
        body: JSON.stringify({ id: row.id }),
      });
      setTestResults((cur) => ({ ...cur, [row.id]: r }));
      if (r.overall === 'ok') toast.success(`${r.emailDomain}: 连接正常`);
      else if (r.overall === 'warn') toast.info(`${r.emailDomain}: 部分检查通过`);
      else toast.error(`${r.emailDomain}: 连接失败`);
    } catch (e: any) {
      toast.error(e.message ?? 'test failed');
    } finally {
      setTesting(null);
    }
  };

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-5xl mx-auto">
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">SSO 配置</h1>
          <p className="text-ink-500 mt-2 max-w-xl text-sm">
            目前仅支持 OIDC 登录。已有 SAML 配置仅供查看与停用，SAML 登录尚未开放。
          </p>
        </div>
        {!forbidden && (
          <button
            onClick={() => setShowAdd(true)}
            className="px-4 py-2 bg-claude-orange hover:bg-claude-orange/90 text-white rounded-lg text-sm font-medium shrink-0"
          >
            + 新增 IdP
          </button>
        )}
      </header>

      {forbidden && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm">
          <div className="font-medium text-amber-900 mb-1">需要 admin 权限</div>
          <div className="text-amber-800">
            SSO 配置会影响整个组织的登录。请联系平台管理员把你的邮箱加到{' '}
            <code className="font-mono bg-white px-1 py-0.5 rounded border border-amber-200">ADMIN_EMAILS</code>{' '}
            后重试。
          </div>
        </div>
      )}

      {!forbidden && rows === null && (
        <div className="text-ink-400 text-sm py-8">加载中…</div>
      )}

      {!forbidden && rows && rows.length === 0 && (
        <div className="rounded-xl border border-dashed border-cream-400 bg-cream-100/50 p-10 text-center">
          <div className="text-ink-700 font-medium mb-1">还没有 IdP 配置</div>
          <div className="text-ink-500 text-sm mb-4">点击右上角"新增 IdP"配置第一个企业身份提供商</div>
        </div>
      )}

      {!forbidden && rows && rows.length > 0 && (
        <div className="space-y-3">
          {rows.map((row) => (
            <SsoRowCard
              key={row.id}
              row={row}
              testResult={testResults[row.id]}
              testing={testing === row.id}
              onToggle={() => onToggle(row)}
              onTest={() => onTest(row)}
              onDelete={() => onDelete(row)}
            />
          ))}
        </div>
      )}

      {showAdd && (
        <AddSsoModal
          onClose={() => setShowAdd(false)}
          onCreated={(r) => {
            setRows((cur) => [r, ...(cur ?? [])]);
            setShowAdd(false);
            toast.success(`已添加 ${r.emailDomain}`);
          }}
        />
      )}
    </main>
  );
}

function SsoRowCard({
  row,
  testResult,
  testing,
  onToggle,
  onTest,
  onDelete,
}: {
  row: SsoRow;
  testResult?: TestResult;
  testing: boolean;
  onToggle: () => void;
  onTest: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={`bg-white rounded-2xl border ${row.enabled ? 'border-cream-400' : 'border-cream-300 opacity-70'} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1.5">
            <span className="font-mono text-base text-ink-900">{row.emailDomain}</span>
            <span
              className={`text-xs px-2 py-0.5 rounded-full font-medium uppercase ${
                row.protocol === 'oidc' ? 'bg-blue-100 text-blue-800' : 'bg-purple-100 text-purple-800'
              }`}
            >
              {row.protocol === 'saml' ? 'SAML · 未开放' : 'OIDC'}
            </span>
            {!row.enabled && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-cream-300 text-ink-600">已停用</span>
            )}
            {row.protocol === 'oidc' && row.jitProvisioning && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-cream-200 text-ink-600" title="员工首次登录时自动创建账号">
                JIT
              </span>
            )}
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs text-ink-600 mt-3">
            <div className="flex gap-2">
              <dt className="text-ink-400 shrink-0 w-24">Tenant</dt>
              <dd className="font-mono truncate">{row.tenantId.slice(0, 8)}…</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-400 shrink-0 w-24">Updated</dt>
              <dd>{new Date(row.updatedAt).toLocaleDateString()}</dd>
            </div>
            {row.protocol === 'oidc' && (
              <>
                <div className="flex gap-2">
                  <dt className="text-ink-400 shrink-0 w-24">Issuer</dt>
                  <dd className="font-mono truncate">{row.issuerUrl ?? '—'}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-ink-400 shrink-0 w-24">Client ID</dt>
                  <dd className="font-mono truncate">{row.clientId ?? '—'}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-ink-400 shrink-0 w-24">Secret</dt>
                  <dd>{row.hasClientSecret ? '••••••• 已配置' : '✗ 未配置'}</dd>
                </div>
              </>
            )}
            {row.protocol === 'saml' && (
              <div className="flex gap-2">
                <dt className="text-ink-400 shrink-0 w-24">Metadata</dt>
                <dd>{row.hasMetadataXml ? `${row.metadataXmlLen.toLocaleString()} chars XML` : '✗ 未配置'}</dd>
              </div>
            )}
          </dl>
          {testResult && <TestResultBlock result={testResult} />}
        </div>

        <div className="flex flex-col gap-2 shrink-0">
          <button
            onClick={onTest}
            disabled={testing || row.protocol === 'saml'}
            title={row.protocol === 'saml' ? 'SAML 登录尚未实现，无法测试连接' : undefined}
            className="px-3 py-1.5 bg-cream-200 hover:bg-cream-300 text-ink-800 rounded-lg text-xs font-medium disabled:opacity-50"
          >
            {row.protocol === 'saml' ? '暂不可测试' : testing ? '测试中…' : '测试连接'}
          </button>
          <button
            onClick={onToggle}
            disabled={row.protocol === 'saml' && !row.enabled}
            title={row.protocol === 'saml' && !row.enabled ? 'SAML 登录尚未开放，无法启用' : undefined}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
              row.enabled
                ? 'bg-cream-100 hover:bg-cream-200 text-ink-700 border border-cream-400'
                : 'bg-emerald-100 hover:bg-emerald-200 text-emerald-800'
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {row.enabled ? '停用' : '启用'}
          </button>
          <button
            onClick={onDelete}
            className="px-3 py-1.5 hover:bg-red-50 text-red-700 rounded-lg text-xs font-medium border border-red-200"
          >
            删除
          </button>
        </div>
      </div>
    </div>
  );
}

function TestResultBlock({ result }: { result: TestResult }) {
  const badgeColor =
    result.overall === 'ok'
      ? 'bg-emerald-100 text-emerald-800'
      : result.overall === 'warn'
      ? 'bg-amber-100 text-amber-800'
      : 'bg-red-100 text-red-800';
  return (
    <div className="mt-4 rounded-lg border border-cream-300 bg-cream-50/60 p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badgeColor}`}>
          {result.overall.toUpperCase()}
        </span>
        <span className="text-xs text-ink-500">{new Date(result.testedAt).toLocaleTimeString()}</span>
      </div>
      <ul className="space-y-1">
        {result.checks.map((c, i) => (
          <li key={i} className="flex items-start gap-2 text-xs">
            <span className={c.ok ? 'text-emerald-600' : 'text-red-500'}>{c.ok ? '✓' : '✗'}</span>
            <span className="font-mono text-ink-700">{c.name}</span>
            {c.detail && <span className="text-ink-500">— {c.detail}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddSsoModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (r: SsoRow) => void;
}) {
  const toast = useToast();
  const [tenantId, setTenantId] = useState('');
  const [emailDomain, setEmailDomain] = useState('');
  const [issuerUrl, setIssuerUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [jitProvisioning, setJitProvisioning] = useState(true);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!tenantId || !emailDomain) {
      toast.error('tenantId 和 emailDomain 必填');
      return;
    }
    setSaving(true);
    try {
      const payload: any = {
        tenantId,
        emailDomain,
        protocol: 'oidc',
        jitProvisioning,
        issuerUrl,
        clientId,
      };
      if (clientSecret) payload.clientSecret = clientSecret;
      const created = await request<SsoRow>('/admin/sso', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onCreated(created);
    } catch (e: any) {
      toast.error(e.message ?? 'create failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-ink-900/40 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl border border-cream-400 max-w-2xl w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6 border-b border-cream-200 flex items-center justify-between">
          <h2 className="font-serif text-xl text-ink-900">新增 IdP 配置</h2>
          <button onClick={onClose} className="text-ink-400 hover:text-ink-700 text-2xl leading-none">×</button>
        </div>
        <div className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Tenant ID">
              <input value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="UUID" className={inp} />
            </Field>
            <Field label="邮箱域名">
              <input value={emailDomain} onChange={(e) => setEmailDomain(e.target.value)} placeholder="acme.com" className={inp} />
            </Field>
          </div>

          <Field label="协议">
            <div className="flex gap-2">
              <button
                type="button"
                aria-pressed="true"
                className="flex-1 px-3 py-2 rounded-lg text-sm font-medium border border-claude-orange bg-claude-orange/10 text-claude-orange"
              >
                OIDC
              </button>
              <button
                type="button"
                disabled
                title="SAML 登录尚未实现"
                aria-pressed="false"
                className="flex-1 px-3 py-2 rounded-lg text-sm font-medium border border-cream-400 text-ink-400 cursor-not-allowed"
              >
                SAML 2.0 · 未开放
              </button>
            </div>
          </Field>

          <Field label="Issuer URL" hint="例如 https://login.acme.com/realms/main">
            <input value={issuerUrl} onChange={(e) => setIssuerUrl(e.target.value)} placeholder="https://..." className={inp} />
          </Field>
          <Field label="Client ID">
            <input value={clientId} onChange={(e) => setClientId(e.target.value)} className={inp} />
          </Field>
          <Field label="Client Secret" hint="只显示一次；存储时会加密">
            <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} className={inp} />
            </Field>

          <label className="flex items-center gap-2 text-sm text-ink-700 cursor-pointer">
            <input
              type="checkbox"
              checked={jitProvisioning}
              onChange={(e) => setJitProvisioning(e.target.checked)}
              className="accent-claude-orange"
            />
            <span>启用 JIT 自动配置（首次登录时自动创建账号）</span>
          </label>
        </div>

        <div className="p-6 border-t border-cream-200 flex items-center justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-ink-700 hover:bg-cream-100 rounded-lg">
            取消
          </button>
          <button
            onClick={submit}
            disabled={saving}
            className="px-5 py-2 bg-claude-orange hover:bg-claude-orange/90 text-white rounded-lg text-sm font-medium disabled:opacity-50"
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

const inp = 'w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm focus:outline-none focus:border-claude-orange';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-ink-700 mb-1">{label}</label>
      {hint && <div className="text-[11px] text-ink-400 mb-1.5">{hint}</div>}
      {children}
    </div>
  );
}
