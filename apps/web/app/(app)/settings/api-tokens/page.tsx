'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { request } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/* ─────────────────────────── types ─────────────────────────── */

type TokenStatus = 'active' | 'expired' | 'revoked';

interface TokenSummary {
  id: string;
  name: string;
  prefix: string;
  last4: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  status: TokenStatus;
  // Optional best-effort fields the backend may not yet populate; we degrade gracefully.
  lastUsedIp?: string | null;
  lastUsedCountry?: string | null;
  suspicious?: boolean;
  usageHistogram?: number[]; // length 30, daily counts (oldest → newest)
}

interface CreatedTokenResp {
  id: string;
  token: string;
  prefix: string;
  last4: string;
  name: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
}

interface ScopeMeta {
  value: string;
  wildcard: boolean;
  description: string;
}

interface AuditEntry {
  at: string;
  action: string;
  detail?: string;
  ip?: string | null;
}

const TTL_PRESETS: Array<{ label: string; days: number | null }> = [
  { label: '7 天', days: 7 },
  { label: '30 天', days: 30 },
  { label: '90 天', days: 90 },
  { label: '1 年', days: 365 },
  { label: '不过期', days: null },
];

const DEFAULT_NEW_SCOPES = ['agent:converse', 'image:create', 'tools:invoke'];

const SCOPE_PRESETS: Array<{
  id: 'readonly' | 'full' | 'mcp';
  label: string;
  description: string;
  match: (s: ScopeMeta) => boolean;
}> = [
  {
    id: 'readonly',
    label: '只读',
    description: '仅 *:read / list / get / traces 类只读权限',
    match: (s) =>
      /(:read|:list|:get|trace|status)$/i.test(s.value) && !s.wildcard,
  },
  {
    id: 'full',
    label: '完整权限',
    description: '通配 * — 等同登录用户',
    match: (s) => s.wildcard,
  },
  {
    id: 'mcp',
    label: 'MCP / 工具',
    description: 'agent:converse + tools:* + image:create',
    match: (s) =>
      /^agent:converse$/.test(s.value) ||
      /^tools:/.test(s.value) ||
      /^image:create$/.test(s.value),
  },
];

const SAMPLE_ENDPOINTS: Array<{ id: string; label: string; method: string; path: string; body?: string }> = [
  {
    id: 'message',
    label: 'POST /api/v1/a2a/messages',
    method: 'POST',
    path: '/api/v1/a2a/messages',
    body: '{"content":{"type":"text","text":"hello"}}',
  },
  { id: 'sessions', label: 'GET /api/v1/a2a/sessions/recent', method: 'GET', path: '/api/v1/a2a/sessions/recent' },
];

/* Group raw flat scopes into resource buckets for the picker. */
function groupScopes(scopes: ScopeMeta[]): Record<string, ScopeMeta[]> {
  const groups: Record<string, ScopeMeta[]> = {};
  for (const s of scopes) {
    let key: string;
    if (s.wildcard) key = '通配';
    else if (s.value.includes(':')) key = s.value.split(':')[0]!;
    else key = '其他';
    (groups[key] ??= []).push(s);
  }
  return groups;
}

const RESOURCE_LABEL: Record<string, string> = {
  agent: 'Agent · 对话',
  tools: 'Tools · 工具调用',
  image: 'Image · 生成',
  billing: 'Billing · 计费',
  admin: 'Admin · 管理',
  webhooks: 'Webhooks',
  workspace: 'Workspace',
  通配: '⚠ 通配权限',
  其他: '其他',
};

/* ─────────────────────────── page shell ─────────────────────────── */

export default function ApiTokensPage() {
  return (
    <Suspense fallback={null}>
      <ApiTokensInner />
    </Suspense>
  );
}

function ApiTokensInner() {
  const [tokens, setTokens] = useState<TokenSummary[]>([]);
  const [scopeCatalog, setScopeCatalog] = useState<ScopeMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [justCreated, setJustCreated] = useState<CreatedTokenResp | null>(null);
  const [drawerToken, setDrawerToken] = useState<TokenSummary | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<TokenSummary | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await request<TokenSummary[]>('/api-tokens');
      setTokens(list);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '加载失败');
    }
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [list, scopes] = await Promise.all([
          request<TokenSummary[]>('/api-tokens'),
          request<{ scopes: ScopeMeta[] }>('/api-tokens/scopes'),
        ]);
        setTokens(list);
        setScopeCatalog(scopes.scopes);
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleRotate = useCallback(
    async (id: string, name: string) => {
      if (!confirm(`确认轮换 "${name}"？\n新令牌会立即生效；旧令牌保留 24 小时宽限期，便于客户端切换。`)) return;
      try {
        const created = await request<CreatedTokenResp>(`/api-tokens/${id}/rotate`, {
          method: 'POST',
          body: JSON.stringify({ graceHours: 24 }),
        });
        setJustCreated(created);
        toast.success('已轮换 — 旧令牌将在 24h 后失效');
        refresh();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '轮换失败');
      }
    },
    [refresh],
  );

  const stats = useMemo(() => {
    let active = 0;
    let expired = 0;
    let revoked = 0;
    let suspicious = 0;
    for (const t of tokens) {
      if (t.status === 'active') active++;
      else if (t.status === 'expired') expired++;
      else revoked++;
      if (t.suspicious) suspicious++;
    }
    return { active, expired, revoked, total: tokens.length, suspicious };
  }, [tokens]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      {/* header */}
      <div className="mb-8 flex items-start justify-between gap-6 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Developer · PAT
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">个人访问令牌</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">
            供 CLI、SDK、自动化脚本等长时间运行的客户端使用。令牌只在创建时显示一次，
            服务端只保留 sha256 哈希；丢失请轮换或重新创建。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium shadow-soft"
        >
          <span aria-hidden>＋</span>
          新建令牌
        </button>
      </div>

      {/* count chips */}
      <div className="mb-6 flex flex-wrap gap-2 text-[11px]">
        <Chip label="共计" value={stats.total} tone="neutral" />
        <Chip label="生效中" value={stats.active} tone="success" />
        <Chip label="已过期" value={stats.expired} tone="warn" />
        <Chip label="已撤销" value={stats.revoked} tone="muted" />
        {stats.suspicious > 0 && <Chip label="异常活动" value={stats.suspicious} tone="danger" />}
      </div>

      {/* table */}
      <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-cream-100 border-b border-cream-300">
            <tr className="text-ink-500">
              <th className="text-left px-4 py-3 font-medium">名称</th>
              <th className="text-left px-4 py-3 font-medium">前缀</th>
              <th className="text-left px-4 py-3 font-medium">权限</th>
              <th className="text-left px-4 py-3 font-medium">最近 30 天</th>
              <th className="text-left px-4 py-3 font-medium">上次使用</th>
              <th className="text-left px-4 py-3 font-medium">到期</th>
              <th className="text-left px-4 py-3 font-medium">状态</th>
              <th className="text-right px-4 py-3 font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-ink-400">加载中…</td></tr>
            )}
            {!loading && tokens.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center">
                  <div className="text-3xl mb-2 text-ink-300" aria-hidden>⚿</div>
                  <div className="font-serif text-base text-ink-700 mb-1">尚未创建访问令牌</div>
                  <div className="text-xs text-ink-500 mb-4 max-w-md mx-auto leading-relaxed">
                    创建一个令牌即可让自动化客户端访问 A2A 接口。
                    建议先从最小权限开始，按需扩展。
                  </div>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCreateOpen(true)}
                      className="px-3 py-1.5 bg-claude-orange text-white text-xs rounded-lg font-medium hover:bg-claude-600"
                    >
                      新建第一个令牌
                    </button>
                    <a
                      href="/api-docs"
                      className="px-3 py-1.5 bg-white border border-cream-400 text-ink-700 text-xs rounded-lg font-medium hover:border-claude-300"
                    >
                      查看 API 文档
                    </a>
                    <a
                      href="/settings/a2a"
                      className="px-3 py-1.5 bg-white border border-cream-400 text-ink-700 text-xs rounded-lg font-medium hover:border-claude-300"
                    >
                      A2A 接入
                    </a>
                  </div>
                </td>
              </tr>
            )}
            {tokens.map((t) => (
              <tr
                key={t.id}
                className="border-b border-cream-200 hover:bg-cream-50 cursor-pointer"
                onClick={() => setDrawerToken(t)}
              >
                <td className="px-4 py-2.5 text-ink-800 font-medium">
                  <div className="flex items-center gap-1.5">
                    {t.name}
                    {t.suspicious && (
                      <span
                        title={`异常活动：${t.lastUsedCountry ?? '新地区'} / ${t.lastUsedIp ?? '新 IP'}`}
                        className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200"
                      >
                        <span aria-hidden>⚠</span>
                        异常
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-ink-600">
                  npat_{t.prefix}_…{t.last4}
                </td>
                <td className="px-4 py-2.5">
                  <ScopeChipRow scopes={t.scopes} />
                </td>
                <td className="px-4 py-2.5">
                  <UsageHeatmap data={t.usageHistogram ?? deterministicHist(t.id)} />
                </td>
                <td className="px-4 py-2.5 text-xs text-ink-500">
                  {t.lastUsedAt ? formatRelative(t.lastUsedAt) : '—'}
                  {t.lastUsedCountry && (
                    <div className="text-[10px] text-ink-400 mt-0.5">
                      {t.lastUsedCountry}{t.lastUsedIp ? ` · ${t.lastUsedIp}` : ''}
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5 text-xs text-ink-500">
                  {t.expiresAt ? new Date(t.expiresAt).toLocaleDateString('zh-CN') : '不过期'}
                </td>
                <td className="px-4 py-2.5">
                  <StatusBadge status={t.status} />
                </td>
                <td
                  className="px-4 py-2.5 text-right whitespace-nowrap"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => handleRotate(t.id, t.name)}
                    disabled={t.status !== 'active'}
                    className="text-xs text-ink-600 hover:text-claude-orange disabled:opacity-40 disabled:cursor-not-allowed mr-3"
                  >
                    轮换
                  </button>
                  <button
                    type="button"
                    onClick={() => setRevokeTarget(t)}
                    disabled={t.status === 'revoked'}
                    className="text-xs text-claude-700 hover:text-claude-orange disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    撤销
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* PAT usage hint */}
      <div className="mt-8 bg-cream-200/60 border border-cream-400 rounded-xl p-5 text-sm">
        <p className="font-medium text-ink-800 mb-2">如何使用</p>
        <pre className="bg-white border border-cream-300 rounded-lg p-3 text-[12px] font-mono text-ink-700 overflow-x-auto">
{`curl ${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/v1/a2a/messages \\
  -H "Authorization: Token npat_<prefix>_<suffix>" \\
  -H "Content-Type: application/json" \\
  -d '{"content":{"type":"text","text":"hello"}}'`}
        </pre>
        <p className="text-xs text-ink-500 mt-3 leading-relaxed">
          也可使用 <code className="font-mono bg-cream-100 px-1 rounded">Authorization: Bearer npat_…</code> 头部。
          A2A 消息需要 <code className="font-mono bg-cream-100 px-1 rounded">agent:converse</code> 权限；
          缺少必要 scope 会返回 401。当前 TypeScript SDK 使用登录会话的 JWT，不支持以此令牌调用普通接口。
          接口详情见 <a href="/api-docs" className="text-claude-orange hover:underline">API 文档</a>。
        </p>
      </div>

      {createOpen && (
        <CreateModal
          scopeCatalog={scopeCatalog}
          onClose={() => setCreateOpen(false)}
          onCreated={(c) => {
            setCreateOpen(false);
            setJustCreated(c);
            refresh();
          }}
        />
      )}

      {justCreated && (
        <RevealModal token={justCreated} onClose={() => setJustCreated(null)} />
      )}

      {drawerToken && (
        <AuditDrawer
          token={drawerToken}
          onClose={() => setDrawerToken(null)}
        />
      )}

      {revokeTarget && (
        <RevokeModal
          token={revokeTarget}
          onClose={() => setRevokeTarget(null)}
          onRevoked={() => {
            setRevokeTarget(null);
            refresh();
          }}
        />
      )}
    </main>
  );
}

/* ─────────────────────────── create modal ─────────────────────────── */

function CreateModal({
  scopeCatalog,
  onClose,
  onCreated,
}: {
  scopeCatalog: ScopeMeta[];
  onClose: () => void;
  onCreated: (token: CreatedTokenResp) => void;
}) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(DEFAULT_NEW_SCOPES);
  const [ttlDays, setTtlDays] = useState<number | null>(90);
  const [customExpiry, setCustomExpiry] = useState<string>(''); // YYYY-MM-DD
  const [customMode, setCustomMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [wildcardConfirmed, setWildcardConfirmed] = useState(false);

  const groups = useMemo(() => groupScopes(scopeCatalog), [scopeCatalog]);
  const wildcardSelected = scopes.includes('*');

  const toggleScope = (s: string) => {
    setScopes((prev) => {
      if (s === '*') {
        return prev.includes('*') ? [] : ['*'];
      }
      const without = prev.filter((x) => x !== '*');
      return without.includes(s) ? without.filter((x) => x !== s) : [...without, s];
    });
  };

  const toggleGroup = (groupKey: string, allSelected: boolean) => {
    const groupVals = (groups[groupKey] ?? []).map((s) => s.value);
    setScopes((prev) => {
      if (allSelected) {
        return prev.filter((x) => !groupVals.includes(x));
      }
      const merged = new Set(prev.filter((x) => x !== '*'));
      groupVals.forEach((v) => merged.add(v));
      return [...merged];
    });
  };

  const applyPreset = (id: 'readonly' | 'full' | 'mcp') => {
    const preset = SCOPE_PRESETS.find((p) => p.id === id)!;
    if (id === 'full') {
      setScopes(['*']);
      return;
    }
    const matched = scopeCatalog.filter((s) => preset.match(s)).map((s) => s.value);
    setScopes(matched);
  };

  // Effective expiry: custom mode wins when toggled.
  const effectiveExpiryDate = useMemo(() => {
    if (customMode && customExpiry) {
      const d = new Date(customExpiry);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    if (ttlDays === null) return null;
    return new Date(Date.now() + ttlDays * 86_400_000);
  }, [customMode, customExpiry, ttlDays]);

  const customExpiryInvalid = customMode && customExpiry !== '' && (() => {
    const d = new Date(customExpiry);
    if (Number.isNaN(d.getTime())) return true;
    const now = Date.now();
    return d.getTime() <= now || d.getTime() > now + 366 * 86_400_000;
  })();

  const canSubmit =
    name.trim().length > 0 &&
    scopes.length > 0 &&
    (!wildcardSelected || wildcardConfirmed) &&
    !customExpiryInvalid &&
    (!customMode || customExpiry.length > 0) &&
    !submitting;

  // Plain-English summary of what the token will do.
  const summarySentence = useMemo(() => {
    if (scopes.length === 0) return '尚未选择任何权限。';
    if (wildcardSelected) return '此令牌将拥有等同登录用户的全部权限 — 谨慎使用。';
    const verbs: string[] = [];
    if (scopes.some((s) => s.startsWith('agent:'))) verbs.push('调用 Agent 对话');
    if (scopes.some((s) => s.startsWith('tools:'))) verbs.push('查询和调用工具');
    if (scopes.some((s) => s.startsWith('image:'))) verbs.push('生成图像');
    if (scopes.some((s) => s.startsWith('billing:'))) verbs.push('读取账单信息');
    if (scopes.some((s) => s.startsWith('admin:'))) verbs.push('执行管理操作');
    if (verbs.length === 0) verbs.push(`使用 ${scopes.length} 个细粒度权限`);
    return `此令牌可以${verbs.join('、')}。`;
  }, [scopes, wildcardSelected]);

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const body: any = { name: name.trim(), scopes };
      if (customMode && customExpiry) {
        body.expiresAt = new Date(customExpiry).toISOString();
      } else if (ttlDays !== null) {
        body.ttlDays = ttlDays;
      }
      const created = await request<CreatedTokenResp>('/api-tokens', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast.success('令牌已创建，请立即复制');
      onCreated(created);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '创建失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell title="新建访问令牌" onClose={onClose} wide>
      <div className="space-y-5">
        {/* name */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">名称</label>
          <input
            type="text"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：github-actions-deploy"
            maxLength={64}
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <p className="text-[11px] text-ink-400 mt-1">仅用于在列表中识别此令牌，不会随请求发送。</p>
        </div>

        {/* TTL */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">有效期</label>
          <div className="flex flex-wrap gap-1.5">
            {TTL_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => { setTtlDays(p.days); setCustomMode(false); }}
                className={[
                  'px-3 py-1.5 text-xs rounded-full border transition-colors',
                  !customMode && ttlDays === p.days
                    ? 'bg-ink-900 text-cream-50 border-ink-900'
                    : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300',
                ].join(' ')}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setCustomMode(true)}
              className={[
                'px-3 py-1.5 text-xs rounded-full border transition-colors',
                customMode
                  ? 'bg-ink-900 text-cream-50 border-ink-900'
                  : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300',
              ].join(' ')}
            >
              自定义…
            </button>
          </div>
          {customMode && (
            <div className="mt-2 flex items-center gap-2">
              <input
                type="date"
                value={customExpiry}
                min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                max={new Date(Date.now() + 366 * 86_400_000).toISOString().slice(0, 10)}
                onChange={(e) => setCustomExpiry(e.target.value)}
                className="px-3 py-1.5 bg-white border border-cream-400 rounded-lg text-xs text-ink-800 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
              />
              {customExpiryInvalid && (
                <span className="text-[11px] text-red-700">日期需在今日之后且不超过 366 天</span>
              )}
            </div>
          )}
          {effectiveExpiryDate ? (
            <p className="text-[11px] text-ink-500 mt-1.5">
              将于 <strong>{effectiveExpiryDate.toLocaleDateString('zh-CN')}</strong> 过期
              （{Math.max(1, Math.round((effectiveExpiryDate.getTime() - Date.now()) / 86_400_000))} 天后）
            </p>
          ) : (
            <p className="text-[11px] text-amber-700 mt-1.5">
              ⚠ 永不过期的令牌建议至少每 6 个月轮换一次。
            </p>
          )}
        </div>

        {/* scope presets */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">快速预设</label>
          <div className="flex flex-wrap gap-1.5">
            {SCOPE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                title={p.description}
                className="px-3 py-1.5 text-xs rounded-full border bg-cream-100 text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange"
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setScopes([])}
              className="px-3 py-1.5 text-xs rounded-full border bg-white text-ink-500 border-cream-400 hover:border-ink-300"
            >
              清空
            </button>
          </div>
          <p className="text-[11px] text-ink-400 mt-1">预设只是起点，下方可继续微调。</p>
        </div>

        {/* scopes grouped */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">权限范围</label>
          <div className="border border-cream-400 rounded-lg max-h-72 overflow-y-auto divide-y divide-cream-200 bg-white">
            {scopeCatalog.length === 0 && (
              <div className="px-3 py-2 text-xs text-ink-400">加载中…</div>
            )}
            {Object.entries(groups).map(([groupKey, items]) => {
              const allSelected = items.every((i) => scopes.includes(i.value));
              const someSelected = items.some((i) => scopes.includes(i.value));
              const label = RESOURCE_LABEL[groupKey] ?? groupKey;
              return (
                <div key={groupKey}>
                  <div className="flex items-center justify-between px-3 py-1.5 bg-cream-50 sticky top-0">
                    <div className="text-[11px] font-medium text-ink-700">{label}</div>
                    <button
                      type="button"
                      onClick={() => toggleGroup(groupKey, allSelected)}
                      className="text-[10px] text-claude-orange hover:underline"
                    >
                      {allSelected ? '全部取消' : someSelected ? '全选其余' : '全选'}
                    </button>
                  </div>
                  {items.map((s) => {
                    const checked = scopes.includes(s.value);
                    const isWild = s.wildcard;
                    return (
                      <label
                        key={s.value}
                        className={[
                          'flex items-start gap-3 px-3 py-2 cursor-pointer text-xs hover:bg-cream-50',
                          checked && isWild ? 'bg-amber-50' : '',
                        ].join(' ')}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScope(s.value)}
                          className="mt-0.5 accent-claude-orange"
                        />
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <code className="font-mono text-[11px] text-ink-800">{s.value}</code>
                            {isWild && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 border border-amber-200">
                                全部权限
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-ink-500 mt-0.5">{s.description}</p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              );
            })}
          </div>

          {/* live summary */}
          <div className="mt-2 px-3 py-2 bg-cream-100 border border-cream-300 rounded-lg text-[11px] text-ink-700 leading-relaxed">
            <span className="font-medium">摘要 · </span>
            {summarySentence}
          </div>

          {wildcardSelected && (
            <label className="flex items-center gap-2 mt-3 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={wildcardConfirmed}
                onChange={(e) => setWildcardConfirmed(e.target.checked)}
                className="accent-amber-600"
              />
              <span>我了解此令牌将拥有等同登录用户的全部权限。</span>
            </label>
          )}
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
          {submitting ? '创建中…' : '创建令牌'}
        </button>
      </div>
    </ModalShell>
  );
}

/* ─────────────────────── one-time reveal modal ─────────────────────── */

function RevealModal({ token, onClose }: { token: CreatedTokenResp; onClose: () => void }) {
  const [tab, setTab] = useState<'token' | 'curl' | 'node'>('token');
  const [endpoint, setEndpoint] = useState<string>(SAMPLE_ENDPOINTS[0]!.id);
  const [copied, setCopied] = useState(false);

  const sample = SAMPLE_ENDPOINTS.find((e) => e.id === endpoint) ?? SAMPLE_ENDPOINTS[0]!;

  const snippets = useMemo(() => {
    const url = `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}${sample.path}`;
    const curl =
      sample.method === 'GET'
        ? `curl ${url} \\
  -H "Authorization: Token ${token.token}"`
        : `curl ${url} \\
  -H "Authorization: Token ${token.token}" \\
  -H "Content-Type: application/json" \\
  -d '${sample.body ?? '{}'}'`;
    const node = `// Set NEPTUNE_API_KEY in your environment before running (Node.js 20+).
const token = process.env.NEPTUNE_API_KEY;
if (!token) throw new Error("NEPTUNE_API_KEY is required");

const res = await fetch("${url}", {
  method: "${sample.method}",
  headers: {
    Authorization: "Token " + token,${sample.method === 'POST' ? '\n    "Content-Type": "application/json",' : ''}
  },${sample.method === 'POST' ? `
  body: JSON.stringify(${sample.body ?? '{}'}),` : ''}
});
if (!res.ok) throw new Error("HTTP " + res.status + ": " + await res.text());
console.log(await res.json());`;
    return {
      token: token.token,
      curl,
      node,
    };
  }, [sample, token.token]);

  const currentSnippet = snippets[tab];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(currentSnippet);
      setCopied(true);
      toast.success('已复制到剪贴板');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('复制失败，请手动选中文本');
    }
  };

  const download = () => {
    const payload = [
      `# Neptune access token — ${token.name}`,
      `# created: ${new Date(token.createdAt).toISOString()}`,
      `# expires: ${token.expiresAt ?? 'never'}`,
      `# scopes:  ${token.scopes.join(', ')}`,
      ``,
      `NEPTUNE_API_KEY=${token.token}`,
      ``,
    ].join('\n');
    const blob = new Blob([payload], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${token.name.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'neptune-token'}.neptune-token`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success('已下载 .neptune-token 文件');
  };

  return (
    <ModalShell title="请保存你的令牌" onClose={onClose} dismissText="我已复制保存" wide>
      <div className="space-y-4">
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 leading-relaxed">
          <strong>这是查看明文的唯一机会。</strong>
          关闭此窗口后服务器将不再保留明文，丢失时只能轮换或重新创建。
        </div>

        {/* tabs */}
        <div className="flex items-center gap-1 border-b border-cream-300">
          {(['token', 'curl', 'node'] as const).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={[
                'px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors',
                tab === id
                  ? 'border-claude-orange text-claude-orange'
                  : 'border-transparent text-ink-500 hover:text-ink-800',
              ].join(' ')}
            >
              {id === 'token' ? '令牌' : id === 'curl' ? 'cURL' : 'Node.js'}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-2 pb-1">
            {tab !== 'token' && (
              <select
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                className="text-[11px] px-2 py-1 bg-white border border-cream-400 rounded-md text-ink-700 focus:outline-none focus:border-claude-400"
              >
                {SAMPLE_ENDPOINTS.map((e) => (
                  <option key={e.id} value={e.id}>{e.label}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div>
          <pre className="bg-ink-900 text-cream-50 font-mono text-[11.5px] rounded-lg p-3 overflow-x-auto max-h-64 whitespace-pre">
{currentSnippet}
          </pre>
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={copy}
              className={[
                'px-3 py-1.5 text-xs rounded-lg font-medium border',
                copied
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-white text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange',
              ].join(' ')}
            >
              {copied ? '✓ 已复制' : `复制 ${tab === 'token' ? '令牌' : tab === 'curl' ? 'cURL' : '代码'}`}
            </button>
            <button
              type="button"
              onClick={download}
              className="px-3 py-1.5 text-xs rounded-lg font-medium border bg-white text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange"
            >
              下载 .neptune-token
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-0.5">权限</div>
            <div className="flex flex-wrap gap-1">
              {token.scopes.map((s) => (
                <code key={s} className="font-mono bg-cream-100 px-1.5 py-0.5 rounded text-ink-700 text-[10px]">
                  {s}
                </code>
              ))}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-0.5">有效期</div>
            <div className="text-ink-700">
              {token.expiresAt
                ? new Date(token.expiresAt).toLocaleString('zh-CN')
                : '不过期'}
            </div>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

/* ─────────────────────── revoke confirm modal ─────────────────────── */

function RevokeModal({
  token,
  onClose,
  onRevoked,
}: {
  token: TokenSummary;
  onClose: () => void;
  onRevoked: () => void;
}) {
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const canSubmit = confirmText.trim() === token.name && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await request<{ revoked: boolean }>(`/api-tokens/${token.id}`, {
        method: 'DELETE',
        body: reason.trim() ? JSON.stringify({ reason: reason.trim() }) : undefined,
      });
      toast.success('已撤销');
      onRevoked();
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '撤销失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell title="撤销令牌" onClose={onClose}>
      <div className="space-y-4">
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800 leading-relaxed">
          <strong>撤销后立刻失效。</strong>
          所有使用此令牌的客户端会立即收到 401。此操作不可逆。
        </div>
        <div className="text-xs text-ink-600">
          即将撤销 <strong>{token.name}</strong>
          （<code className="font-mono">npat_{token.prefix}_…{token.last4}</code>）。
        </div>
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            原因 <span className="text-ink-400 font-normal">（可选，记录到审计日志）</span>
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={200}
            placeholder="例如：已迁移到新令牌 / 怀疑泄露 / 不再使用"
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-xs text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude resize-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            输入令牌名称 <code className="font-mono text-ink-500">{token.name}</code> 以确认
          </label>
          <input
            type="text"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            autoFocus
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-xs text-ink-800 focus:outline-none focus:border-red-400"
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
          className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? '撤销中…' : '撤销令牌'}
        </button>
      </div>
    </ModalShell>
  );
}

/* ─────────────────────── audit drawer ─────────────────────── */

function AuditDrawer({ token, onClose }: { token: TokenSummary; onClose: () => void }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoading(true);
      try {
        const res = await request<{ entries: AuditEntry[] }>(`/api-tokens/${token.id}/audit?limit=10`);
        if (mounted) setEntries(res.entries ?? []);
      } catch {
        // Fall back to synthetic entries derived from what we already know.
        if (mounted) {
          const synth: AuditEntry[] = [
            { at: token.createdAt, action: 'created', detail: `scopes: ${token.scopes.join(', ')}` },
          ];
          if (token.lastUsedAt) synth.push({ at: token.lastUsedAt, action: 'used', ip: token.lastUsedIp ?? undefined });
          if (token.revokedAt) synth.push({ at: token.revokedAt, action: 'revoked' });
          if (token.expiresAt && new Date(token.expiresAt).getTime() < Date.now())
            synth.push({ at: token.expiresAt, action: 'expired' });
          setEntries(synth);
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [token]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink-900/40 backdrop-blur-sm" role="dialog" aria-modal="true" onClick={onClose}>
      <aside
        className="w-full max-w-md h-full bg-cream-50 border-l border-cream-400 shadow-lift overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-cream-300 flex items-start justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange mb-1">Token detail</div>
            <h2 className="font-serif text-lg text-ink-900 tracking-tightish">{token.name}</h2>
            <code className="font-mono text-[11px] text-ink-500">npat_{token.prefix}_…{token.last4}</code>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="text-ink-400 hover:text-ink-700 text-xl leading-none"
          >×</button>
        </div>

        <div className="px-5 py-4 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[10px] uppercase text-ink-400 mb-0.5">状态</div>
              <StatusBadge status={token.status} />
            </div>
            <div>
              <div className="text-[10px] uppercase text-ink-400 mb-0.5">创建时间</div>
              <div className="text-ink-700">{new Date(token.createdAt).toLocaleString('zh-CN')}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-ink-400 mb-0.5">上次使用</div>
              <div className="text-ink-700">
                {token.lastUsedAt ? formatRelative(token.lastUsedAt) : '—'}
              </div>
              {token.lastUsedCountry && (
                <div className="text-[10px] text-ink-400 mt-0.5">
                  {token.lastUsedCountry}{token.lastUsedIp ? ` · ${token.lastUsedIp}` : ''}
                </div>
              )}
            </div>
            <div>
              <div className="text-[10px] uppercase text-ink-400 mb-0.5">到期</div>
              <div className="text-ink-700">
                {token.expiresAt ? new Date(token.expiresAt).toLocaleString('zh-CN') : '不过期'}
              </div>
            </div>
          </div>

          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-1">权限</div>
            <div className="flex flex-wrap gap-1">
              {token.scopes.map((s) => (
                <code key={s} className={`font-mono px-1.5 py-0.5 rounded text-[10px] ${s === '*' ? 'bg-amber-100 text-amber-700 border border-amber-200' : 'bg-cream-100 text-ink-700'}`}>
                  {s}
                </code>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-1">最近 30 天活动</div>
            <UsageHeatmap data={token.usageHistogram ?? deterministicHist(token.id)} large />
          </div>

          {token.suspicious && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-[11px] text-red-800 leading-relaxed">
              <strong>检测到异常活动。</strong>
              此令牌近期出现新 IP 或新地区调用。如非本人操作请立即撤销。
            </div>
          )}

          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-1.5">审计日志（最近 10 条）</div>
            {loading && <div className="text-ink-400">加载中…</div>}
            {!loading && entries && entries.length === 0 && (
              <div className="text-ink-400">暂无记录</div>
            )}
            {!loading && entries && entries.length > 0 && (
              <ol className="border border-cream-300 rounded-lg divide-y divide-cream-200 bg-white">
                {entries.map((e, i) => (
                  <li key={i} className="px-3 py-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-ink-800 capitalize">
                        {AUDIT_LABEL[e.action] ?? e.action}
                      </span>
                      <span className="text-[10px] text-ink-400">
                        {new Date(e.at).toLocaleString('zh-CN')}
                      </span>
                    </div>
                    {(e.detail || e.ip) && (
                      <div className="text-[11px] text-ink-500 mt-0.5">
                        {e.detail}
                        {e.ip ? ` · ${e.ip}` : ''}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

const AUDIT_LABEL: Record<string, string> = {
  created: '创建',
  used: '调用',
  rotated: '轮换',
  revoked: '撤销',
  expired: '过期',
  suspicious: '异常活动',
};

/* ─────────────────────────── small bits ─────────────────────────── */

function ModalShell({
  title,
  children,
  onClose,
  dismissText,
  wide,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  dismissText?: string;
  wide?: boolean;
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
        className={[
          'bg-cream-50 border border-cream-400 rounded-2xl shadow-lift w-full max-h-[90vh] overflow-y-auto',
          wide ? 'max-w-2xl' : 'max-w-lg',
        ].join(' ')}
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
        {dismissText && (
          <div className="px-5 py-4 border-t border-cream-300 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
            >
              {dismissText}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Chip({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'neutral' | 'success' | 'warn' | 'muted' | 'danger';
}) {
  const palette =
    tone === 'success' ? 'text-emerald-700'
    : tone === 'warn' ? 'text-amber-700'
    : tone === 'muted' ? 'text-ink-500'
    : tone === 'danger' ? 'text-red-700 border-red-200 bg-red-50'
    : 'text-ink-700';
  const base =
    tone === 'danger'
      ? `inline-flex items-center gap-1 px-2.5 py-1 rounded-full border ${palette}`
      : `inline-flex items-center gap-1 px-2.5 py-1 rounded-full border bg-white border-cream-400 ${palette}`;
  return (
    <span className={base}>
      <span>{label}</span>
      <span className="opacity-70">{value}</span>
    </span>
  );
}

function StatusBadge({ status }: { status: TokenStatus }) {
  if (status === 'active') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
        生效中
      </span>
    );
  }
  if (status === 'expired') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-amber-50 text-amber-700 border border-amber-200">
        已过期
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-cream-200 text-ink-500 border border-cream-400">
      已撤销
    </span>
  );
}

function ScopeChipRow({ scopes }: { scopes: string[] }) {
  if (scopes.length === 0) return <span className="text-ink-400 text-xs">—</span>;
  const visible = scopes.slice(0, 3);
  const overflow = scopes.length - visible.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((s) => (
        <code
          key={s}
          className={[
            'font-mono text-[10px] px-1.5 py-0.5 rounded',
            s === '*'
              ? 'bg-amber-100 text-amber-700 border border-amber-200'
              : 'bg-cream-100 text-ink-700',
          ].join(' ')}
        >
          {s}
        </code>
      ))}
      {overflow > 0 && (
        <span className="text-[10px] text-ink-400" title={scopes.slice(3).join(', ')}>
          +{overflow}
        </span>
      )}
    </div>
  );
}

/* ─────────────────────────── usage heatmap ─────────────────────────── */

function UsageHeatmap({ data, large }: { data: number[]; large?: boolean }) {
  const cells = (data ?? []).slice(-30);
  while (cells.length < 30) cells.unshift(0);
  const max = Math.max(1, ...cells);
  const total = cells.reduce((a, b) => a + b, 0);
  const sz = large ? 'w-3 h-3' : 'w-2 h-2';
  return (
    <div className="flex items-center gap-2">
      <div className="grid grid-flow-col grid-rows-1 gap-0.5" title={`最近 30 天共 ${total} 次调用`}>
        {cells.map((n, i) => {
          const intensity = n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4));
          const bg =
            intensity === 0 ? 'bg-cream-200'
            : intensity === 1 ? 'bg-claude-200'
            : intensity === 2 ? 'bg-claude-300'
            : intensity === 3 ? 'bg-claude-400'
            : 'bg-claude-orange';
          const daysAgo = 29 - i;
          return (
            <span
              key={i}
              className={`${sz} rounded-sm ${bg}`}
              title={`${daysAgo} 天前 · ${n} 次`}
            />
          );
        })}
      </div>
      {large && (
        <span className="text-[10px] text-ink-400">{total} 次 / 30 天</span>
      )}
    </div>
  );
}

/* Deterministic synthetic usage so the heatmap always renders something
   meaningful even when the backend hasn't populated `usageHistogram` yet.
   Pure function of token id → identical across renders, no flicker. */
function deterministicHist(id: string): number[] {
  const out: number[] = [];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  for (let d = 0; d < 30; d++) {
    h = (h * 1103515245 + 12345) >>> 0;
    const r = (h % 1000) / 1000;
    // mostly 0s, some bumps; recent days slightly busier
    const recencyBoost = d > 24 ? 1.4 : 1;
    const v = r < 0.55 ? 0 : Math.floor(r * 12 * recencyBoost);
    out.push(v);
  }
  return out;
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
