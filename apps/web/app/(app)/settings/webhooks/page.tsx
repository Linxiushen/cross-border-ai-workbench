'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { request } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/* ─────────────────────────── Types ─────────────────────────── */

type ExternalStatus = 'pending' | 'delivered' | 'failed' | 'dead';

interface EndpointSummary {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  description: string | null;
  secretPreview: string;
  lastDeliveryStatus: ExternalStatus | null;
  lastDeliveryAt: string | null;
  successRate7d: number | null;
  deliveryCount7d: number;
  createdAt: string;
  updatedAt: string;
}

type Health = 'green' | 'amber' | 'red' | 'idle';

interface DebugSignatureResult {
  ok: boolean;
  reason:
    | 'ok'
    | 'malformed_header'
    | 'stale_timestamp'
    | 'no_matching_signature'
    | 'body_mutated';
  timestamp: number | null;
  skewSec: number | null;
  expectedHash: string | null;
  providedHash: string | null;
  explanation: string;
}

interface CreatedEndpoint extends EndpointSummary {
  secret: string;
}

interface EventCatalogEntry {
  value: string;
  group: string;
  description: string;
}

interface DeliveryRow {
  id: string;
  endpointId: string;
  event: string;
  status: ExternalStatus;
  statusCode: number | null;
  attempts: number;
  responseSnippet: string | null;
  nextRetryAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

interface DeliveryDetail extends DeliveryRow {
  payload: unknown;
  responseBody: string | null;
  signature: string;
}

interface TenantStats {
  endpoints: number;
  activeEndpoints: number;
  pausedEndpoints: number;
  failedEndpoints: number;
  deliveries7d: number;
  successRate7d: number | null;
  deadLetters7d: number;
}

/* ─────────────────────────── Page Shell ─────────────────────────── */

export default function WebhooksPage() {
  return (
    <Suspense fallback={null}>
      <WebhooksInner />
    </Suspense>
  );
}

function WebhooksInner() {
  const [endpoints, setEndpoints] = useState<EndpointSummary[]>([]);
  const [catalog, setCatalog] = useState<EventCatalogEntry[]>([]);
  const [stats, setStats] = useState<TenantStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [justCreated, setJustCreated] = useState<CreatedEndpoint | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [debugFor, setDebugFor] = useState<EndpointSummary | null>(null);
  const [replayFor, setReplayFor] = useState<EndpointSummary | null>(null);
  const [drawer, setDrawer] = useState<{ endpointId: string; deliveryId: string } | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [eps, st] = await Promise.all([
        request<EndpointSummary[]>('/webhook-endpoints'),
        request<TenantStats>('/webhook-endpoints/stats'),
      ]);
      setEndpoints(eps);
      setStats(st);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '加载失败');
    }
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [eps, st, cat] = await Promise.all([
          request<EndpointSummary[]>('/webhook-endpoints'),
          request<TenantStats>('/webhook-endpoints/stats'),
          request<{ events: EventCatalogEntry[] }>('/webhook-endpoints/events'),
        ]);
        setEndpoints(eps);
        setStats(st);
        setCatalog(cat.events);
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleToggle = useCallback(
    async (ep: EndpointSummary) => {
      try {
        const updated = await request<EndpointSummary>(`/webhook-endpoints/${ep.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !ep.enabled }),
        });
        setEndpoints((prev) => prev.map((e) => (e.id === ep.id ? updated : e)));
        toast.success(updated.enabled ? '已启用' : '已暂停');
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '操作失败');
      }
    },
    [],
  );

  const handleDelete = useCallback(
    async (ep: EndpointSummary) => {
      if (!confirm(`确认删除 webhook ${ep.url}？历史投递记录会一并删除，无法恢复。`)) return;
      try {
        await request<{ deleted: boolean }>(`/webhook-endpoints/${ep.id}`, { method: 'DELETE' });
        setEndpoints((prev) => prev.filter((e) => e.id !== ep.id));
        if (expandedId === ep.id) setExpandedId(null);
        toast.success('已删除');
        refreshAll();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '删除失败');
      }
    },
    [expandedId, refreshAll],
  );

  const handleTest = useCallback(async (ep: EndpointSummary) => {
    const t = toast.info('正在发送测试事件…');
    try {
      const res = await request<{ ok: boolean; statusCode: number; responseSnippet: string }>(
        `/webhook-endpoints/${ep.id}/test`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        toast.success(`测试事件已送达 (${res.statusCode})`);
      } else {
        toast.error(`接收端返回 ${res.statusCode}：${res.responseSnippet || '空响应'}`);
      }
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '测试失败');
    }
  }, []);

  // 死信端点（连续多次失败被自动暂停）单独陈列在底部，避免和健康端点混在一起。
  const liveEndpoints = endpoints.filter((e) => e.enabled);
  const pausedEndpoints = endpoints.filter((e) => !e.enabled);
  const totalDead = stats?.deadLetters7d ?? 0;

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* header */}
      <div className="mb-8 flex items-start justify-between gap-6 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Developer · Outgoing Webhooks
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">Webhook 投递控制台</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">
            Neptune 会把事件 POST 到你提供的 HTTPS URL。每次投递都用共享 secret 进行
            HMAC-SHA256 签名；接收端只需校验 <code className="font-mono text-[12px] bg-cream-100 px-1 rounded">X-Neptune-Signature</code>
            即可。失败按 1 分钟 → 5 分钟 → 30 分钟自动重试。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              // 没有端点时无从调试 — 提示用户先建一个。
              if (endpoints.length === 0) {
                toast.info('先建一个 webhook 才能调试签名');
                return;
              }
              setDebugFor(endpoints[0]);
            }}
            className="px-3 py-2 text-xs rounded-lg border border-cream-400 bg-white text-ink-700 hover:border-ink-300 hover:text-claude-orange"
          >
            签名调试器
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium shadow-soft"
          >
            <span aria-hidden>＋</span>
            新建 Webhook
          </button>
        </div>
      </div>

      {/* stats row */}
      {stats && (
        <div className="mb-6 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <StatCard label="活跃端点" value={String(stats.activeEndpoints)} sub={`共 ${stats.endpoints} 个`} />
          <StatCard
            label="7 日投递"
            value={stats.deliveries7d.toLocaleString()}
            sub={stats.successRate7d != null ? `成功率 ${(stats.successRate7d * 100).toFixed(1)}%` : '尚无投递'}
          />
          <StatCard
            label="死信"
            value={String(stats.deadLetters7d)}
            sub="重试 3 次后仍失败"
            tone={stats.deadLetters7d > 0 ? 'warn' : 'neutral'}
          />
          <StatCard
            label="自动暂停"
            value={String(stats.failedEndpoints)}
            sub="连续 50 次失败的端点"
            tone={stats.failedEndpoints > 0 ? 'warn' : 'neutral'}
          />
        </div>
      )}

      {/* table */}
      <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-cream-100 border-b border-cream-300">
            <tr className="text-ink-500">
              <th className="text-left px-4 py-3 font-medium">URL</th>
              <th className="text-left px-4 py-3 font-medium">事件</th>
              <th className="text-left px-4 py-3 font-medium">最近投递</th>
              <th className="text-left px-4 py-3 font-medium">健康度</th>
              <th className="text-left px-4 py-3 font-medium">状态</th>
              <th className="text-right px-4 py-3 font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-ink-400">
                  加载中…
                </td>
              </tr>
            )}
            {!loading && endpoints.length === 0 && (
              <tr>
                <td colSpan={6} className="px-0 py-0">
                  <EmptyState onCreate={() => setCreateOpen(true)} />
                </td>
              </tr>
            )}
            {liveEndpoints.map((ep) => (
              <EndpointRow
                key={ep.id}
                endpoint={ep}
                expanded={expandedId === ep.id}
                onToggleExpand={() => setExpandedId(expandedId === ep.id ? null : ep.id)}
                onToggleEnabled={() => handleToggle(ep)}
                onDelete={() => handleDelete(ep)}
                onTest={() => handleTest(ep)}
                onChanged={refreshAll}
                onOpenDelivery={(deliveryId) => setDrawer({ endpointId: ep.id, deliveryId })}
                onOpenReplay={() => setReplayFor(ep)}
                onOpenDebug={() => setDebugFor(ep)}
              />
            ))}
          </tbody>
        </table>
      </div>

      {/* dead-letter / paused section — visually separated 红字提示 */}
      {pausedEndpoints.length > 0 && (
        <div className="mt-8">
          <div className="flex items-center gap-2 mb-3">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            <h2 className="font-serif text-base text-ink-800">
              已暂停 / 死信端点
              <span className="text-xs text-ink-500 ml-2 font-sans">
                共 {pausedEndpoints.length} 个，需手动确认后启用
              </span>
            </h2>
          </div>
          <div className="bg-rose-50/40 border border-rose-200 rounded-2xl overflow-hidden">
            <table className="w-full text-sm">
              <tbody>
                {pausedEndpoints.map((ep) => (
                  <EndpointRow
                    key={ep.id}
                    endpoint={ep}
                    expanded={expandedId === ep.id}
                    onToggleExpand={() => setExpandedId(expandedId === ep.id ? null : ep.id)}
                    onToggleEnabled={() => handleToggle(ep)}
                    onDelete={() => handleDelete(ep)}
                    onTest={() => handleTest(ep)}
                    onChanged={refreshAll}
                    onOpenDelivery={(deliveryId) => setDrawer({ endpointId: ep.id, deliveryId })}
                    onOpenReplay={() => setReplayFor(ep)}
                    onOpenDebug={() => setDebugFor(ep)}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {totalDead > 0 && (
            <p className="text-[11px] text-rose-600 mt-2">
              过去 7 天有 {totalDead} 条死信投递。建议先用「签名调试器」与「重放」定位失败原因，再启用。
            </p>
          )}
        </div>
      )}

      {/* signature verification snippet */}
      <div className="mt-8 bg-cream-200/60 border border-cream-400 rounded-xl p-5 text-sm">
        <p className="font-medium text-ink-800 mb-2">如何校验签名</p>
        <pre className="bg-white border border-cream-300 rounded-lg p-3 text-[12px] font-mono text-ink-700 overflow-x-auto">
{`import crypto from 'node:crypto';

export function verifyNeptune(rawBody, header, secret) {
  // header 形如:  t=1716700000,v1=abcd...
  const parts = Object.fromEntries(header.split(',').map(kv => kv.split('=')));
  const expected = crypto
    .createHmac('sha256', secret)
    .update(\`\${parts.t}.\${rawBody}\`)
    .digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(parts.v1, 'hex'),
    Buffer.from(expected, 'hex'),
  );
}`}
        </pre>
        <p className="text-xs text-ink-500 mt-3 leading-relaxed">
          建议拒绝 timestamp 偏差 &gt; 5 分钟的请求，并对 secret 进行常量时间比较，
          防止时序攻击。Neptune 不会在同一秒内重发同一条 delivery — 用{' '}
          <code className="font-mono bg-cream-100 px-1 rounded">X-Neptune-Delivery</code>{' '}
          做幂等键即可。
        </p>
      </div>

      {createOpen && (
        <CreateModal
          catalog={catalog}
          onClose={() => setCreateOpen(false)}
          onCreated={(c) => {
            setCreateOpen(false);
            setJustCreated(c);
            refreshAll();
          }}
        />
      )}
      {justCreated && <RevealModal endpoint={justCreated} onClose={() => setJustCreated(null)} />}
      {debugFor && (
        <SignatureDebuggerModal
          endpoints={endpoints}
          initialId={debugFor.id}
          onClose={() => setDebugFor(null)}
        />
      )}
      {replayFor && (
        <ReplayModal
          endpoint={replayFor}
          onClose={() => setReplayFor(null)}
          onReplayed={() => {
            refreshAll();
          }}
        />
      )}
      {drawer && (
        <DeliveryDrawer
          endpointId={drawer.endpointId}
          deliveryId={drawer.deliveryId}
          onClose={() => setDrawer(null)}
          onRetried={() => refreshAll()}
        />
      )}
    </main>
  );
}

/* ────────────────────────── Endpoint Row ────────────────────────── */

function EndpointRow({
  endpoint,
  expanded,
  onToggleExpand,
  onToggleEnabled,
  onDelete,
  onTest,
  onChanged,
  onOpenDelivery,
  onOpenReplay,
  onOpenDebug,
}: {
  endpoint: EndpointSummary;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleEnabled: () => void;
  onDelete: () => void;
  onTest: () => void;
  onChanged: () => void;
  onOpenDelivery: (deliveryId: string) => void;
  onOpenReplay: () => void;
  onOpenDebug: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <>
      <tr className="border-b border-cream-200 hover:bg-cream-50/40">
        <td className="px-4 py-2.5 text-ink-800">
          <button
            type="button"
            onClick={onToggleExpand}
            className="flex items-center gap-2 text-left group"
          >
            <span
              className={`inline-block w-3 text-ink-400 transition-transform ${
                expanded ? 'rotate-90 text-claude-orange' : ''
              }`}
              aria-hidden
            >
              ▶
            </span>
            <span>
              <span className="font-mono text-xs break-all">{endpoint.url}</span>
              {endpoint.description && (
                <span className="block text-[11px] text-ink-500 mt-0.5">
                  {endpoint.description}
                </span>
              )}
              <span className="block text-[10px] text-ink-400 mt-0.5">
                secret: {endpoint.secretPreview}
              </span>
            </span>
          </button>
        </td>
        <td className="px-4 py-2.5">
          <EventChips events={endpoint.events} />
        </td>
        <td className="px-4 py-2.5 text-xs text-ink-500">
          {endpoint.lastDeliveryAt ? (
            <div className="flex flex-col">
              <DeliveryStatusBadge status={endpoint.lastDeliveryStatus ?? 'pending'} />
              <span className="mt-1 text-ink-400">{formatRelative(endpoint.lastDeliveryAt)}</span>
            </div>
          ) : (
            <span className="text-ink-400">尚无投递</span>
          )}
        </td>
        <td className="px-4 py-2.5 text-xs">
          <HealthBadge
            rate={endpoint.successRate7d}
            total={endpoint.deliveryCount7d}
            lastStatus={endpoint.lastDeliveryStatus}
          />
        </td>
        <td className="px-4 py-2.5">
          <EnabledBadge enabled={endpoint.enabled} />
        </td>
        <td className="px-4 py-2.5 text-right whitespace-nowrap relative">
          <button
            type="button"
            onClick={onTest}
            className="text-xs text-ink-600 hover:text-claude-orange mr-3"
          >
            测试
          </button>
          <button
            type="button"
            onClick={onOpenReplay}
            className="text-xs text-ink-600 hover:text-claude-orange mr-3"
          >
            重放
          </button>
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            className="text-xs text-ink-600 hover:text-claude-orange px-1"
            aria-label="更多"
          >
            …
          </button>
          {menuOpen && (
            <div
              className="absolute right-2 top-9 z-20 bg-white border border-cream-400 rounded-lg shadow-lift py-1 min-w-[140px] text-left"
              onMouseLeave={() => setMenuOpen(false)}
            >
              <MenuItem
                onClick={() => {
                  setMenuOpen(false);
                  onOpenDebug();
                }}
              >
                签名调试器
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenuOpen(false);
                  onToggleEnabled();
                }}
              >
                {endpoint.enabled ? '暂停' : '启用'}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenuOpen(false);
                  onDelete();
                }}
                tone="danger"
              >
                删除
              </MenuItem>
            </div>
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-cream-200 bg-cream-50/30">
          <td colSpan={6} className="px-4 py-4">
            <DeliveryPanel
              endpointId={endpoint.id}
              onChanged={onChanged}
              onOpenDelivery={onOpenDelivery}
            />
          </td>
        </tr>
      )}
    </>
  );
}

function MenuItem({
  onClick,
  children,
  tone = 'neutral',
}: {
  onClick: () => void;
  children: React.ReactNode;
  tone?: 'neutral' | 'danger';
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full text-left px-3 py-1.5 text-xs hover:bg-cream-100 ${
        tone === 'danger' ? 'text-rose-700' : 'text-ink-700'
      }`}
    >
      {children}
    </button>
  );
}

/* ────────────────────────── Delivery Panel ────────────────────────── */

function DeliveryPanel({
  endpointId,
  onChanged,
  onOpenDelivery,
}: {
  endpointId: string;
  onChanged: () => void;
  onOpenDelivery: (deliveryId: string) => void;
}) {
  const [rows, setRows] = useState<DeliveryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<ExternalStatus | ''>('');
  const [eventFilter, setEventFilter] = useState<string>('');
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : '';
      const res = await request<{ items: DeliveryRow[]; nextCursor: string | null }>(
        `/webhook-endpoints/${endpointId}/deliveries${qs}`,
      );
      setRows(res.items);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '加载失败');
    } finally {
      setLoading(false);
    }
  }, [endpointId, statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const onRetry = useCallback(
    async (dId: string) => {
      setRetryingId(dId);
      try {
        const res = await request<{ ok: boolean; statusCode: number; delivery: DeliveryRow }>(
          `/webhook-endpoints/${endpointId}/deliveries/${dId}/retry`,
          { method: 'POST' },
        );
        if (res.ok) {
          toast.success(`重投成功 (${res.statusCode})`);
        } else {
          toast.error(`重投失败：HTTP ${res.statusCode}`);
        }
        await load();
        onChanged();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '重投失败');
      } finally {
        setRetryingId(null);
      }
    },
    [endpointId, load, onChanged],
  );

  // 抽出当前 rows 里出现过的事件名，给 chip 过滤器用。
  const eventOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) set.add(r.event);
    return Array.from(set).sort();
  }, [rows]);

  const visibleRows = useMemo(
    () => (eventFilter ? rows.filter((r) => r.event === eventFilter) : rows),
    [rows, eventFilter],
  );

  return (
    <div>
      <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
        <div className="text-xs uppercase tracking-eyebrow text-ink-500">投递时间线（最近 50 条）</div>
        <div className="flex gap-1 flex-wrap">
          {(['', 'delivered', 'failed', 'pending', 'dead'] as const).map((s) => (
            <button
              key={s || 'all'}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-2.5 py-1 text-[11px] rounded-full border ${
                statusFilter === s
                  ? 'bg-ink-900 text-cream-50 border-ink-900'
                  : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300'
              }`}
            >
              {s === '' ? '全部' : externalStatusLabel(s)}
            </button>
          ))}
          <button
            type="button"
            onClick={load}
            className="px-2.5 py-1 text-[11px] rounded-full border bg-white text-ink-600 border-cream-400 hover:border-ink-300 ml-1"
            aria-label="刷新"
            title="刷新"
          >
            ↻
          </button>
        </div>
      </div>

      {/* event-type filter chips — only show if multiple events present */}
      {eventOptions.length > 1 && (
        <div className="flex items-center gap-1 flex-wrap mb-3">
          <span className="text-[10px] uppercase text-ink-400 tracking-eyebrow mr-1">事件</span>
          <button
            type="button"
            onClick={() => setEventFilter('')}
            className={`px-2 py-0.5 text-[10px] rounded font-mono border ${
              eventFilter === ''
                ? 'bg-claude-orange text-white border-claude-orange'
                : 'bg-white text-ink-600 border-cream-300 hover:border-ink-300'
            }`}
          >
            all
          </button>
          {eventOptions.map((ev) => (
            <button
              key={ev}
              type="button"
              onClick={() => setEventFilter(ev === eventFilter ? '' : ev)}
              className={`px-2 py-0.5 text-[10px] rounded font-mono border ${
                eventFilter === ev
                  ? 'bg-claude-orange text-white border-claude-orange'
                  : 'bg-white text-ink-600 border-cream-300 hover:border-ink-300'
              }`}
            >
              {ev}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="text-center py-6 text-ink-400 text-xs">加载中…</div>
      ) : visibleRows.length === 0 ? (
        <div className="text-center py-6 text-ink-400 text-xs">无投递记录</div>
      ) : (
        <ul className="space-y-1.5">
          {visibleRows.map((row) => (
            <DeliveryTimelineItem
              key={row.id}
              row={row}
              onOpen={() => onOpenDelivery(row.id)}
              onRetry={() => onRetry(row.id)}
              retrying={retryingId === row.id}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 单条投递的时间线 item。
 * 状态色条 + 状态徽章 + 事件名 + HTTP 码 + 尝试次数 + 相对时间 + 操作。
 * 整行可点击 → 打开侧边抽屉看完整请求/响应。
 */
function DeliveryTimelineItem({
  row,
  onOpen,
  onRetry,
  retrying,
}: {
  row: DeliveryRow;
  onOpen: () => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  const statusColor =
    row.status === 'delivered'
      ? 'bg-emerald-400'
      : row.status === 'failed'
        ? 'bg-amber-400'
        : row.status === 'dead'
          ? 'bg-rose-500'
          : 'bg-ink-300';
  return (
    <li
      className="group flex items-center gap-3 bg-white border border-cream-300 rounded-lg hover:border-ink-300 hover:shadow-soft transition cursor-pointer"
      onClick={onOpen}
    >
      <span className={`w-1 h-9 rounded-l ${statusColor}`} aria-hidden />
      <div className="flex-1 min-w-0 py-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <DeliveryStatusBadge status={row.status} />
          <code className="font-mono text-[11px] text-ink-800 truncate">{row.event}</code>
          {row.statusCode != null && (
            <span className="text-[11px] text-ink-500">
              → HTTP <span className="font-mono">{row.statusCode}</span>
            </span>
          )}
          <span className="text-[10px] text-ink-400">
            尝试 {row.attempts}
            {row.nextRetryAt && row.status === 'failed' && (
              <>
                {' · '}下次重试 {formatRelative(row.nextRetryAt)}
              </>
            )}
          </span>
        </div>
        {row.responseSnippet && (
          <div className="text-[10px] text-ink-400 mt-0.5 truncate">{row.responseSnippet}</div>
        )}
      </div>
      <div className="text-[10px] text-ink-400 whitespace-nowrap pr-2">
        {formatRelative(row.createdAt)}
      </div>
      <div className="flex items-center gap-3 pr-3 whitespace-nowrap">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
          disabled={retrying}
          className="text-[11px] text-claude-700 hover:text-claude-orange disabled:opacity-40"
          title="使用新签名重投同一 payload"
        >
          {retrying ? '重投中…' : '使用新签名重投'}
        </button>
        <span className="text-[11px] text-ink-400 group-hover:text-claude-orange" aria-hidden>
          →
        </span>
      </div>
    </li>
  );
}

/**
 * Right-side drawer showing one delivery's full lifecycle:
 *   - request headers (synthesized from server payload — Neptune ships fixed envelope)
 *   - signed `X-Neptune-Signature`
 *   - raw payload (formatted JSON)
 *   - response body
 *   - manual retry + "resend with new signature" actions
 */
function DeliveryDrawer({
  endpointId,
  deliveryId,
  onClose,
  onRetried,
}: {
  endpointId: string;
  deliveryId: string;
  onClose: () => void;
  onRetried: () => void;
}) {
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await request<DeliveryDetail>(
        `/webhook-endpoints/${endpointId}/deliveries/${deliveryId}`,
      );
      setDetail(d);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '加载明细失败');
    } finally {
      setLoading(false);
    }
  }, [endpointId, deliveryId]);

  useEffect(() => {
    load();
  }, [load]);

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(label);
      toast.success(`${label} 已复制`);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      toast.error('复制失败');
    }
  };

  const retry = useCallback(async () => {
    setRetrying(true);
    try {
      const res = await request<{ ok: boolean; statusCode: number }>(
        `/webhook-endpoints/${endpointId}/deliveries/${deliveryId}/retry`,
        { method: 'POST' },
      );
      if (res.ok) toast.success(`重投成功 (${res.statusCode})`);
      else toast.error(`重投失败：HTTP ${res.statusCode}`);
      onRetried();
      await load();
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '重投失败');
    } finally {
      setRetrying(false);
    }
  }, [endpointId, deliveryId, onRetried, load]);

  const payloadStr = useMemo(
    () => (detail ? safeStringify(detail.payload) : ''),
    [detail],
  );

  // 推断时间戳：从 signature 头里抠出 t=<ts>
  const tsFromSig = useMemo(() => {
    if (!detail?.signature) return null;
    const m = /t=(\d+)/.exec(detail.signature);
    return m ? Number(m[1]) : null;
  }, [detail?.signature]);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-ink-900/40 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <aside
        className="bg-cream-50 border-l border-cream-400 shadow-lift w-full max-w-2xl h-full overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 bg-cream-50/95 backdrop-blur px-5 py-4 border-b border-cream-300 flex items-center justify-between">
          <div>
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">投递明细</div>
            <h2 className="font-serif text-base text-ink-900">
              {detail ? detail.event : `delivery #${deliveryId}`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-ink-400 hover:text-ink-700 text-2xl leading-none"
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        {loading || !detail ? (
          <div className="px-5 py-12 text-center text-ink-400 text-xs">加载中…</div>
        ) : (
          <div className="px-5 py-5 space-y-5 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <KV label="状态">
                <DeliveryStatusBadge status={detail.status} />
              </KV>
              <KV label="HTTP 响应码">
                <code className="font-mono text-ink-800">{detail.statusCode ?? '—'}</code>
              </KV>
              <KV label="投递 ID">
                <code className="font-mono text-ink-800 break-all">{detail.id}</code>
              </KV>
              <KV label="尝试次数">
                <span className="text-ink-700">第 {detail.attempts} 次 / 共 4 次</span>
              </KV>
              <KV label="首次入队">
                <span className="text-ink-700">
                  {new Date(detail.createdAt).toLocaleString('zh-CN')}
                </span>
              </KV>
              <KV label={detail.deliveredAt ? '送达时间' : '下次重试'}>
                <span className="text-ink-700">
                  {detail.deliveredAt
                    ? new Date(detail.deliveredAt).toLocaleString('zh-CN')
                    : detail.nextRetryAt
                      ? new Date(detail.nextRetryAt).toLocaleString('zh-CN')
                      : '—'}
                </span>
              </KV>
            </div>

            {/* request headers — synthesized; Neptune ships a fixed envelope */}
            <section>
              <SectionTitle label="请求头" />
              <pre className="bg-white border border-cream-300 rounded-lg p-3 font-mono text-[11px] text-ink-700 overflow-x-auto">
                {`POST ${'<endpoint url>'} HTTP/1.1
Content-Type: application/json
User-Agent: Neptune-Webhook/1.0
X-Neptune-Event: ${detail.event}
X-Neptune-Delivery: ${detail.id}
X-Neptune-Attempt: ${detail.attempts}
X-Neptune-Signature: ${detail.signature}`}
              </pre>
            </section>

            {/* signature header w/ copy button */}
            <section>
              <SectionTitle label="X-Neptune-Signature" />
              <div className="flex items-stretch gap-2">
                <code className="flex-1 px-3 py-2 bg-ink-900 text-cream-50 font-mono text-[11px] rounded-lg break-all">
                  {detail.signature}
                </code>
                <button
                  type="button"
                  onClick={() => copy('签名头', detail.signature)}
                  className={`px-2 text-[11px] rounded-lg border ${
                    copiedField === '签名头'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-white text-ink-700 border-cream-400 hover:border-claude-300'
                  }`}
                >
                  {copiedField === '签名头' ? '✓' : '复制'}
                </button>
              </div>
              {tsFromSig != null && (
                <p className="text-[10px] text-ink-400 mt-1.5">
                  签名时间戳 t={tsFromSig}（{new Date(tsFromSig * 1000).toLocaleString('zh-CN')}）。
                  接收端建议拒绝偏差 &gt; 5 分钟的请求。
                </p>
              )}
            </section>

            <section>
              <div className="flex items-center justify-between mb-1">
                <SectionTitle label="请求体 (raw payload)" inline />
                <button
                  type="button"
                  onClick={() => copy('payload', payloadStr)}
                  className="text-[10px] text-ink-500 hover:text-claude-orange"
                >
                  {copiedField === 'payload' ? '✓ 已复制' : '复制 JSON'}
                </button>
              </div>
              <pre className="bg-white border border-cream-300 rounded-lg p-3 max-h-72 overflow-auto font-mono text-[11px] text-ink-700">
                {payloadStr}
              </pre>
            </section>

            <section>
              <SectionTitle label="响应体 (前 4 KB)" />
              <pre className="bg-white border border-cream-300 rounded-lg p-3 max-h-72 overflow-auto font-mono text-[11px] text-ink-700 whitespace-pre-wrap">
                {detail.responseBody ?? '（空）'}
              </pre>
            </section>

            <div className="border-t border-cream-300 pt-4 flex items-center justify-between flex-wrap gap-2">
              <p className="text-[10px] text-ink-500 max-w-[60%]">
                重投会生成一个新的签名（基于当前时间戳），原始 payload 不变。
                同一 endpoint 收到的 <code className="font-mono">X-Neptune-Delivery</code> ID 也会更新。
              </p>
              <button
                type="button"
                onClick={retry}
                disabled={retrying}
                className="px-3 py-1.5 bg-claude-orange hover:bg-claude-600 text-white text-xs rounded-lg font-medium disabled:opacity-50"
              >
                {retrying ? '重投中…' : '使用新签名重投'}
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

function KV({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-0.5">{label}</div>
      <div>{children}</div>
    </div>
  );
}

function SectionTitle({ label, inline }: { label: string; inline?: boolean }) {
  return (
    <div
      className={`text-[10px] uppercase tracking-eyebrow text-ink-500 ${inline ? '' : 'mb-1.5'}`}
    >
      {label}
    </div>
  );
}

/* ────────────────────────── Create Modal ────────────────────────── */

function CreateModal({
  catalog,
  onClose,
  onCreated,
}: {
  catalog: EventCatalogEntry[];
  onClose: () => void;
  onCreated: (e: CreatedEndpoint) => void;
}) {
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const grouped = useMemo(() => {
    const map = new Map<string, EventCatalogEntry[]>();
    for (const e of catalog) {
      const list = map.get(e.group) ?? [];
      list.push(e);
      map.set(e.group, list);
    }
    return Array.from(map.entries());
  }, [catalog]);

  const toggle = (v: string) =>
    setEvents((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]));

  const allInGroup = (g: EventCatalogEntry[]) => g.every((e) => events.includes(e.value));
  const toggleAllInGroup = (g: EventCatalogEntry[]) => {
    setEvents((prev) => {
      const values = g.map((e) => e.value);
      if (values.every((v) => prev.includes(v))) {
        return prev.filter((v) => !values.includes(v));
      }
      return Array.from(new Set([...prev, ...values]));
    });
  };

  const canSubmit = url.trim().length > 0 && events.length > 0 && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = { url: url.trim(), events };
      if (description.trim()) body.description = description.trim();
      const created = await request<CreatedEndpoint>('/webhook-endpoints', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast.success('Webhook 已创建，请立即保存 secret');
      onCreated(created);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '创建失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell title="新建 Webhook" onClose={onClose}>
      <div className="space-y-5">
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">投递地址</label>
          <input
            type="url"
            value={url}
            autoFocus
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://api.your-app.com/hooks/neptune"
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude font-mono"
          />
          <p className="text-[11px] text-ink-400 mt-1">
            必须是 http(s)://，禁止指向内网地址 (10.0.0.0/8, 127.0.0.1, 169.254.x.x 等)。
          </p>
        </div>

        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            备注 <span className="text-ink-400">(可选)</span>
          </label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="例如：生产环境 CRM 同步"
            maxLength={80}
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            订阅事件 <span className="text-ink-400">({events.length} 个已选)</span>
          </label>
          <div className="border border-cream-400 rounded-lg max-h-72 overflow-y-auto divide-y divide-cream-200">
            {grouped.length === 0 && (
              <div className="px-3 py-2 text-xs text-ink-400">加载事件目录中…</div>
            )}
            {grouped.map(([groupName, entries]) => (
              <div key={groupName} className="py-1">
                <div className="flex items-center justify-between px-3 py-1.5 bg-cream-50">
                  <span className="text-[11px] font-medium text-ink-600">{groupName}</span>
                  <button
                    type="button"
                    onClick={() => toggleAllInGroup(entries)}
                    className="text-[10px] text-claude-700 hover:text-claude-orange"
                  >
                    {allInGroup(entries) ? '取消全部' : '全选'}
                  </button>
                </div>
                {entries.map((e) => {
                  const checked = events.includes(e.value);
                  return (
                    <label
                      key={e.value}
                      className="flex items-start gap-3 px-3 py-2 cursor-pointer text-xs hover:bg-cream-50"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(e.value)}
                        className="mt-0.5 accent-claude-orange"
                      />
                      <div className="flex-1">
                        <code className="font-mono text-[11px] text-ink-800">{e.value}</code>
                        <p className="text-[11px] text-ink-500 mt-0.5">{e.description}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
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
          {submitting ? '创建中…' : '创建 Webhook'}
        </button>
      </div>
    </ModalShell>
  );
}

/* ─────────────────────── Reveal Modal (secret) ─────────────────────── */

function RevealModal({ endpoint, onClose }: { endpoint: CreatedEndpoint; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(endpoint.secret);
      setCopied(true);
      toast.success('Secret 已复制');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error('复制失败，请手动选中文本');
    }
  };

  return (
    <ModalShell title="请保存你的 Webhook Secret" onClose={onClose} dismissText="我已复制保存">
      <div className="space-y-4">
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 leading-relaxed">
          <strong>这是查看明文的唯一机会。</strong> 关闭此窗口后服务端只保留加密后的 secret，
          后续列表里只显示前缀。请把它存到 KMS / 环境变量 / Vault 等安全位置。
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-eyebrow text-ink-500 mb-1.5">
            Webhook Secret
          </label>
          <div className="flex gap-2">
            <code className="flex-1 px-3 py-2 bg-ink-900 text-cream-50 font-mono text-xs rounded-lg overflow-x-auto whitespace-nowrap">
              {endpoint.secret}
            </code>
            <button
              type="button"
              onClick={copy}
              className={`px-3 py-2 text-xs rounded-lg font-medium border ${
                copied
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-white text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange'
              }`}
            >
              {copied ? '✓ 已复制' : '复制'}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-0.5">URL</div>
            <code className="font-mono text-ink-700 break-all text-[11px]">{endpoint.url}</code>
          </div>
          <div>
            <div className="text-[10px] uppercase text-ink-400 mb-0.5">事件数</div>
            <div className="text-ink-700">{endpoint.events.length}</div>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

/* ────────────────────────── small bits ────────────────────────── */

function StatCard({
  label,
  value,
  sub,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  sub: string;
  tone?: 'neutral' | 'warn';
}) {
  const valueClass = tone === 'warn' ? 'text-amber-700' : 'text-ink-900';
  return (
    <div className="bg-white border border-cream-400 rounded-xl px-4 py-3">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-500">{label}</div>
      <div className={`mt-1 font-serif text-2xl ${valueClass}`}>{value}</div>
      <div className="text-[11px] text-ink-500 mt-0.5">{sub}</div>
    </div>
  );
}

function EventChips({ events }: { events: string[] }) {
  if (events.length === 0) return <span className="text-ink-400 text-xs">—</span>;
  const visible = events.slice(0, 2);
  const overflow = events.length - visible.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((e) => (
        <code
          key={e}
          className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-cream-100 text-ink-700"
        >
          {e}
        </code>
      ))}
      {overflow > 0 && (
        <span className="text-[10px] text-ink-400" title={events.slice(2).join(', ')}>
          +{overflow}
        </span>
      )}
    </div>
  );
}

function EnabledBadge({ enabled }: { enabled: boolean }) {
  if (enabled) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
        启用
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full bg-cream-200 text-ink-500 border border-cream-400">
      已暂停
    </span>
  );
}

function DeliveryStatusBadge({ status }: { status: ExternalStatus }) {
  if (status === 'delivered') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
        已送达
      </span>
    );
  }
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded bg-cream-100 text-ink-600 border border-cream-300">
        投递中
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded bg-amber-50 text-amber-700 border border-amber-200">
        待重试
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded bg-rose-50 text-rose-700 border border-rose-200">
      死信
    </span>
  );
}

function SuccessGauge({ rate, total }: { rate: number; total: number }) {
  const pct = Math.round(rate * 100);
  const tone =
    pct >= 95 ? 'text-emerald-700' : pct >= 80 ? 'text-amber-700' : 'text-rose-700';
  return (
    <div className="flex flex-col">
      <span className={`font-mono ${tone}`}>{pct}%</span>
      <span className="text-[10px] text-ink-400 mt-0.5">{total} 条</span>
    </div>
  );
}

function ModalShell({
  title,
  children,
  onClose,
  dismissText,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  dismissText?: string;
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

/* ────────────────────────── pure helpers ────────────────────────── */

function externalStatusLabel(s: ExternalStatus): string {
  switch (s) {
    case 'delivered':
      return '已送达';
    case 'pending':
      return '投递中';
    case 'failed':
      return '待重试';
    case 'dead':
      return '死信';
  }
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

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/* ─────────────── HealthBadge — green/amber/red dot for endpoint rows ─────────────── */

function HealthBadge({
  rate,
  total,
  lastStatus,
}: {
  rate: number | null;
  total: number;
  lastStatus: ExternalStatus | null;
}) {
  let tone: Health = 'idle';
  let label = '尚无投递';
  if (total === 0) {
    tone = 'idle';
    label = '尚无投递';
  } else if (lastStatus === 'dead') {
    tone = 'red';
    label = '死信';
  } else if (rate == null) {
    tone = 'idle';
    label = '—';
  } else if (rate >= 0.95) {
    tone = 'green';
    label = `健康 ${(rate * 100).toFixed(0)}%`;
  } else if (rate >= 0.8) {
    tone = 'amber';
    label = `波动 ${(rate * 100).toFixed(0)}%`;
  } else {
    tone = 'red';
    label = `异常 ${(rate * 100).toFixed(0)}%`;
  }
  const dot =
    tone === 'green'
      ? 'bg-emerald-500'
      : tone === 'amber'
        ? 'bg-amber-500'
        : tone === 'red'
          ? 'bg-rose-500'
          : 'bg-cream-400';
  const text =
    tone === 'green'
      ? 'text-emerald-700'
      : tone === 'amber'
        ? 'text-amber-700'
        : tone === 'red'
          ? 'text-rose-700'
          : 'text-ink-400';
  return (
    <span className={`inline-flex items-center gap-1.5 ${text}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      <span className="tabular-nums">{label}</span>
    </span>
  );
}

/* ─────────────── Signature debugger modal ─────────────── */

function SignatureDebuggerModal({
  endpoints,
  initialId,
  onClose,
}: {
  endpoints: EndpointSummary[];
  initialId: string;
  onClose: () => void;
}) {
  const [endpointId, setEndpointId] = useState(initialId);
  const [signature, setSignature] = useState('');
  const [body, setBody] = useState('');
  const [result, setResult] = useState<DebugSignatureResult | null>(null);
  const [busy, setBusy] = useState(false);

  const onDebug = useCallback(async () => {
    if (!signature.trim() || !body.trim()) {
      toast.info('粘贴 X-Neptune-Signature 头和原始请求体');
      return;
    }
    setBusy(true);
    try {
      const r = await request<DebugSignatureResult>(
        `/webhook-endpoints/${endpointId}/debug-signature`,
        {
          method: 'POST',
          body: JSON.stringify({ signature, body }),
        },
      );
      setResult(r);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '调试失败');
    } finally {
      setBusy(false);
    }
  }, [endpointId, signature, body]);

  return (
    <ModalShell title="签名调试器" onClose={onClose} dismissText="关闭">
      <div className="space-y-3 text-xs">
        <label className="block">
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium block mb-1">
            端点
          </span>
          <select
            value={endpointId}
            onChange={(e) => setEndpointId(e.target.value)}
            className="w-full px-2 py-1.5 bg-white border border-cream-300 rounded-md text-xs focus:outline-none"
          >
            {endpoints.map((ep) => (
              <option key={ep.id} value={ep.id}>
                {ep.url}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium block mb-1">
            X-Neptune-Signature
          </span>
          <input
            value={signature}
            onChange={(e) => setSignature(e.target.value)}
            placeholder="t=...,v1=..."
            className="w-full px-2 py-1.5 bg-white border border-cream-300 rounded-md text-xs font-mono focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium block mb-1">
            原始请求体
          </span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={6}
            className="w-full px-2 py-1.5 bg-white border border-cream-300 rounded-md text-[11px] font-mono focus:outline-none resize-y"
          />
        </label>
        <button
          type="button"
          onClick={onDebug}
          disabled={busy}
          className="px-3 py-2 bg-ink-900 hover:bg-ink-800 disabled:opacity-50 text-cream-50 text-xs rounded-lg font-medium"
        >
          {busy ? '检查中…' : '检查签名'}
        </button>
        {result && (
          <div
            className={`mt-2 p-3 rounded-md border text-[11px] ${
              result.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <div className="font-medium mb-1">
              {result.ok ? '通过' : `失败: ${result.reason}`}
            </div>
            <div className="text-[11px] leading-relaxed">{result.explanation}</div>
            {result.expectedHash && (
              <div className="mt-2 font-mono text-[10px] text-ink-600 break-all">
                expected: {result.expectedHash}
              </div>
            )}
            {result.providedHash && (
              <div className="font-mono text-[10px] text-ink-600 break-all">
                provided: {result.providedHash}
              </div>
            )}
            {result.skewSec != null && (
              <div className="text-[10px] text-ink-500 mt-1">skew: {result.skewSec}s</div>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
}

/* ─────────────── Replay modal — dispatch a synthetic test event ─────────────── */

function ReplayModal({
  endpoint,
  onClose,
  onReplayed,
}: {
  endpoint: EndpointSummary;
  onClose: () => void;
  onReplayed: () => void;
}) {
  const [event, setEvent] = useState(endpoint.events[0] ?? '');
  const [payload, setPayload] = useState('{\n  "hello": "world"\n}');
  const [busy, setBusy] = useState(false);

  const onSend = useCallback(async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      toast.error('Payload 必须是合法 JSON');
      return;
    }
    if (!event.trim()) {
      toast.error('请选择事件类型');
      return;
    }
    setBusy(true);
    try {
      await request(`/webhook-endpoints/${endpoint.id}/test`, {
        method: 'POST',
        body: JSON.stringify({ event, payload: parsed }),
      });
      toast.success('已派发测试事件');
      onReplayed();
      onClose();
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '派发失败');
    } finally {
      setBusy(false);
    }
  }, [event, payload, endpoint.id, onClose, onReplayed]);

  return (
    <ModalShell title={`派发测试事件 — ${endpoint.url}`} onClose={onClose} dismissText="取消">
      <div className="space-y-3 text-xs">
        <label className="block">
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium block mb-1">
            事件类型
          </span>
          {endpoint.events.length > 0 ? (
            <select
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              className="w-full px-2 py-1.5 bg-white border border-cream-300 rounded-md text-xs focus:outline-none"
            >
              {endpoint.events.map((ev) => (
                <option key={ev} value={ev}>
                  {ev}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              placeholder="例如 listing.created"
              className="w-full px-2 py-1.5 bg-white border border-cream-300 rounded-md text-xs font-mono focus:outline-none"
            />
          )}
        </label>
        <label className="block">
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium block mb-1">
            Payload (JSON)
          </span>
          <textarea
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            rows={8}
            className="w-full px-2 py-1.5 bg-white border border-cream-300 rounded-md text-[11px] font-mono focus:outline-none resize-y"
          />
        </label>
        <button
          type="button"
          onClick={onSend}
          disabled={busy}
          className="px-3 py-2 bg-ink-900 hover:bg-ink-800 disabled:opacity-50 text-cream-50 text-xs rounded-lg font-medium"
        >
          {busy ? '派发中…' : '派发并查看投递'}
        </button>
      </div>
    </ModalShell>
  );
}

/* ─────────────── Empty-state — shown when no webhook endpoints exist ─────────────── */

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-16 px-6">
      <div className="text-4xl mb-3 opacity-70" aria-hidden>
        🔌
      </div>
      <div className="text-sm font-medium text-ink-700">还没有 webhook 端点</div>
      <div className="text-xs text-ink-400 mt-1 max-w-sm leading-relaxed">
        建一个 HTTPS endpoint，Neptune 就会把事件 POST 过来；每次投递都带 HMAC-SHA256 签名。
      </div>
      <button
        type="button"
        onClick={onCreate}
        className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium shadow-soft"
      >
        <span aria-hidden>＋</span>
        新建第一个 Webhook
      </button>
    </div>
  );
}
