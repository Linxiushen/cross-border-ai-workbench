'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { request } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/* ─────────────────────────── types ─────────────────────────── */

type ChatPlatform = 'slack' | 'discord' | 'lark';

interface ChatIntegration {
  id: string;
  platform: ChatPlatform;
  workspaceName: string | null;
  signingSecretMasked: string;
  botTokenMasked: string | null;
  defaultAgentRuntime: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastEventAt: string | null;
}

interface ChatEvent {
  id: string;
  channel: string;
  userText: string;
  agentReply: string | null;
  status: 'queued' | 'processing' | 'replied' | 'failed';
  latencyMs: number | null;
  errorMessage: string | null;
  createdAt: string;
}

const PLATFORM_META: Record<
  ChatPlatform,
  { label: string; icon: string; color: string; secretLabel: string; tokenLabel: string; hint: string }
> = {
  slack: {
    label: 'Slack',
    icon: '#',
    color: '#4A154B',
    secretLabel: 'Signing Secret',
    tokenLabel: 'Bot User OAuth Token (xoxb-…)',
    hint: '在 Slack App → Basic Information → Signing Secret 复制。Bot Token 来自 OAuth & Permissions。',
  },
  discord: {
    label: 'Discord',
    icon: 'Dc',
    color: '#5865F2',
    secretLabel: 'Application Public Key',
    tokenLabel: 'Bot Token (可选)',
    hint: 'Discord Developer Portal → General Information → Public Key（hex 编码）。Bot Token 用于发送 follow-up 消息。',
  },
  lark: {
    label: '飞书 / Lark',
    icon: '飞',
    color: '#00D6B9',
    secretLabel: 'Encrypt Key',
    tokenLabel: 'tenant_access_token (可选)',
    hint: '在 飞书开发者后台 → 凭证与基础信息 → Encrypt Key 复制。token 用于回复消息。',
  },
};

/* ─────────────────────────── page ─────────────────────────── */

export default function ChatIntegrationsPage() {
  return (
    <Suspense fallback={null}>
      <ChatIntegrationsInner />
    </Suspense>
  );
}

function ChatIntegrationsInner() {
  const [list, setList] = useState<ChatIntegration[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const rows = await request<ChatIntegration[]>('/chat-integrations');
      setList(rows);
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '加载失败');
    }
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await refresh();
      setLoading(false);
    })();
  }, [refresh]);

  const handleToggle = useCallback(
    async (i: ChatIntegration) => {
      try {
        await request(`/chat-integrations/${i.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !i.enabled }),
        });
        toast.success(i.enabled ? '已停用' : '已启用');
        refresh();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '更新失败');
      }
    },
    [refresh],
  );

  const handleDelete = useCallback(
    async (i: ChatIntegration) => {
      const label = PLATFORM_META[i.platform].label;
      if (!confirm(`确认删除 ${label} (${i.workspaceName ?? '无 workspace'}) 集成？相关事件历史也会丢失。`)) {
        return;
      }
      try {
        await request(`/chat-integrations/${i.id}`, { method: 'DELETE' });
        toast.success('已删除');
        if (expandedId === i.id) setExpandedId(null);
        refresh();
      } catch (e: any) {
        toast.error(e?.detail ?? e?.message ?? '删除失败');
      }
    },
    [refresh, expandedId],
  );

  const counts = useMemo(() => {
    let slack = 0;
    let discord = 0;
    let lark = 0;
    let enabled = 0;
    for (const i of list) {
      if (i.platform === 'slack') slack++;
      else if (i.platform === 'discord') discord++;
      else if (i.platform === 'lark') lark++;
      if (i.enabled) enabled++;
    }
    return { total: list.length, enabled, slack, discord, lark };
  }, [list]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      {/* header */}
      <div className="mb-8 flex items-start justify-between gap-6 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Chat receivers
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">聊天集成</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">
            把 Slack / Discord / 飞书 的消息接入 LinkFox Agent。在对应平台配置 webhook 指向
            <code className="font-mono bg-cream-100 px-1 rounded mx-1">/chat-receiver/{'{'}platform{'}'}/events</code>
            后，将 signing secret 与 bot token 粘贴到这里。LinkFox 在数据库里 AES-256-GCM 加密存储。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium shadow-soft"
        >
          <span aria-hidden>＋</span>
          新增集成
        </button>
      </div>

      {/* count chips */}
      <div className="mb-6 flex flex-wrap gap-2 text-[11px]">
        <Chip label="共计" value={counts.total} tone="neutral" />
        <Chip label="启用中" value={counts.enabled} tone="success" />
        <Chip label="Slack" value={counts.slack} tone="muted" />
        <Chip label="Discord" value={counts.discord} tone="muted" />
        <Chip label="Lark" value={counts.lark} tone="muted" />
      </div>

      {/* list */}
      <div className="space-y-3">
        {loading && (
          <div className="bg-white border border-cream-400 rounded-2xl p-10 text-center text-ink-400 text-sm">
            加载中…
          </div>
        )}
        {!loading && list.length === 0 && (
          <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
            <div className="text-3xl mb-2 text-ink-300" aria-hidden>※</div>
            <div className="font-serif text-base text-ink-700 mb-1">尚未配置任何聊天集成</div>
            <div className="text-xs text-ink-500 mb-4">
              添加 Slack / Discord / 飞书 webhook 后，Agent 就能在你的 IM 工具里直接回复消息。
            </div>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="px-3 py-1.5 bg-claude-orange text-white text-xs rounded-lg font-medium hover:bg-claude-600"
            >
              添加第一个集成
            </button>
          </div>
        )}
        {!loading &&
          list.map((i) => (
            <IntegrationRow
              key={i.id}
              integration={i}
              expanded={expandedId === i.id}
              onToggleExpand={() => setExpandedId((cur) => (cur === i.id ? null : i.id))}
              onToggleEnabled={() => handleToggle(i)}
              onDelete={() => handleDelete(i)}
            />
          ))}
      </div>

      {/* setup guide */}
      <div className="mt-10 bg-cream-200/60 border border-cream-400 rounded-xl p-5">
        <p className="text-sm font-medium text-ink-800 mb-2">Webhook URL 速查</p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {(['slack', 'discord', 'lark'] as ChatPlatform[]).map((p) => {
            const meta = PLATFORM_META[p];
            const path =
              p === 'discord'
                ? '/chat-receiver/discord/interactions'
                : `/chat-receiver/${p}/events`;
            return (
              <div key={p} className="bg-white border border-cream-300 rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <span
                    className="inline-flex w-5 h-5 rounded items-center justify-center text-[10px] font-serif text-white"
                    style={{ backgroundColor: meta.color }}
                    aria-hidden
                  >
                    {meta.icon}
                  </span>
                  <span className="font-medium text-ink-800">{meta.label}</span>
                </div>
                <code className="font-mono text-[10.5px] text-ink-600 break-all">{path}</code>
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-ink-500 mt-3 leading-relaxed">
          签名校验在服务端使用 HMAC-SHA256 (Slack) / Ed25519 (Discord) / AES-256-CBC + sha256 (Lark)。
          所有 receiver 是 PUBLIC 路由，但仅通过签名通过校验后才会触发 agent。
        </p>
      </div>

      {createOpen && (
        <CreateModal
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      )}
    </main>
  );
}

/* ─────────────────────────── row ─────────────────────────── */

function IntegrationRow({
  integration,
  expanded,
  onToggleExpand,
  onToggleEnabled,
  onDelete,
}: {
  integration: ChatIntegration;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleEnabled: () => void;
  onDelete: () => void;
}) {
  const meta = PLATFORM_META[integration.platform];
  const [events, setEvents] = useState<ChatEvent[] | null>(null);
  const [eventsLoading, setEventsLoading] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    setEventsLoading(true);
    request<ChatEvent[]>(`/chat-integrations/${integration.id}/events`)
      .then((rows) => setEvents(rows))
      .catch((e: any) => toast.error(e?.detail ?? e?.message ?? '加载事件失败'))
      .finally(() => setEventsLoading(false));
  }, [expanded, integration.id]);

  return (
    <div
      className={[
        'bg-white border rounded-2xl transition-colors',
        integration.enabled ? 'border-cream-400' : 'border-cream-300 opacity-75',
      ].join(' ')}
    >
      <div className="flex items-center gap-4 p-4">
        <div
          className="w-10 h-10 rounded-lg flex items-center justify-center font-serif text-sm text-white shadow-soft shrink-0"
          style={{ backgroundColor: meta.color }}
          aria-hidden
        >
          {meta.icon}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-ink-900 truncate">{meta.label}</span>
            {integration.workspaceName && (
              <span className="text-[11px] text-ink-500 font-mono truncate">
                {integration.workspaceName}
              </span>
            )}
            {!integration.enabled && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-cream-200 text-ink-500 border border-cream-400">
                已停用
              </span>
            )}
          </div>
          <div className="text-[11px] text-ink-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              <span className="opacity-60 mr-1">{meta.secretLabel}</span>
              <code className="font-mono">{integration.signingSecretMasked || '(empty)'}</code>
            </span>
            {integration.botTokenMasked && (
              <span>
                <span className="opacity-60 mr-1">token</span>
                <code className="font-mono">{integration.botTokenMasked}</code>
              </span>
            )}
            <span>
              <span className="opacity-60 mr-1">最近事件</span>
              {integration.lastEventAt ? formatRelative(integration.lastEventAt) : '无'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleEnabled}
            className={[
              'px-3 py-1.5 text-xs rounded-lg border font-medium',
              integration.enabled
                ? 'bg-white text-ink-700 border-cream-400 hover:border-ink-300'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100',
            ].join(' ')}
          >
            {integration.enabled ? '停用' : '启用'}
          </button>
          <button
            type="button"
            onClick={onToggleExpand}
            className="px-3 py-1.5 text-xs rounded-lg border bg-white text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange"
          >
            {expanded ? '收起' : '查看事件'}
          </button>
          <button
            type="button"
            onClick={onDelete}
            className="px-3 py-1.5 text-xs rounded-lg border bg-white text-claude-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange"
          >
            删除
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-cream-300 px-4 py-4 bg-cream-50/50 rounded-b-2xl">
          {eventsLoading && (
            <div className="text-xs text-ink-400 py-4 text-center">加载事件…</div>
          )}
          {!eventsLoading && events && events.length === 0 && (
            <div className="text-xs text-ink-500 py-4 text-center">
              暂无事件 — 在 {meta.label} 中 @ 机器人或使用斜杠命令试试。
            </div>
          )}
          {!eventsLoading && events && events.length > 0 && (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-ink-500 border-b border-cream-300">
                  <th className="text-left py-2 px-1.5 font-medium">时间</th>
                  <th className="text-left py-2 px-1.5 font-medium">频道</th>
                  <th className="text-left py-2 px-1.5 font-medium">用户消息</th>
                  <th className="text-left py-2 px-1.5 font-medium">Agent 回复</th>
                  <th className="text-right py-2 px-1.5 font-medium">延迟</th>
                  <th className="text-right py-2 px-1.5 font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className="border-b border-cream-200">
                    <td className="py-2 px-1.5 text-ink-500 whitespace-nowrap">
                      {formatRelative(e.createdAt)}
                    </td>
                    <td className="py-2 px-1.5 font-mono text-[10.5px] text-ink-600 truncate max-w-[120px]">
                      {e.channel}
                    </td>
                    <td className="py-2 px-1.5 text-ink-800 max-w-[200px]">
                      <div className="line-clamp-2">{e.userText}</div>
                    </td>
                    <td className="py-2 px-1.5 text-ink-600 max-w-[260px]">
                      <div className="line-clamp-2">
                        {e.agentReply ?? (
                          <span className="text-ink-400 italic">
                            {e.errorMessage ?? '(no reply)'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-1.5 text-right text-ink-500 whitespace-nowrap">
                      {e.latencyMs != null ? `${e.latencyMs}ms` : '—'}
                    </td>
                    <td className="py-2 px-1.5 text-right">
                      <StatusPill status={e.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── create modal ─────────────────────────── */

function CreateModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const [platform, setPlatform] = useState<ChatPlatform>('slack');
  const [workspaceName, setWorkspaceName] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [botToken, setBotToken] = useState('');
  const [defaultAgentRuntime, setDefaultAgentRuntime] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const meta = PLATFORM_META[platform];

  const canSubmit = signingSecret.trim().length >= 8 && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const body: any = {
        platform,
        signingSecret: signingSecret.trim(),
      };
      if (workspaceName.trim()) body.workspaceName = workspaceName.trim();
      if (botToken.trim()) body.botToken = botToken.trim();
      if (defaultAgentRuntime.trim()) body.defaultAgentRuntime = defaultAgentRuntime.trim();
      await request('/chat-integrations', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast.success(`已添加 ${meta.label} 集成`);
      onCreated();
    } catch (e: any) {
      toast.error(e?.detail ?? e?.message ?? '创建失败');
    } finally {
      setSubmitting(false);
    }
  };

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
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">新增聊天集成</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="text-ink-400 hover:text-ink-700 text-xl leading-none"
          >
            ×
          </button>
        </div>
        <div className="px-5 py-5 space-y-5">
          {/* platform picker */}
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">平台</label>
            <div className="flex gap-1.5">
              {(['slack', 'discord', 'lark'] as ChatPlatform[]).map((p) => {
                const m = PLATFORM_META[p];
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPlatform(p)}
                    className={[
                      'flex-1 px-3 py-2 text-xs rounded-lg border font-medium transition-colors flex items-center gap-2 justify-center',
                      platform === p
                        ? 'bg-ink-900 text-cream-50 border-ink-900'
                        : 'bg-white text-ink-700 border-cream-400 hover:border-ink-300',
                    ].join(' ')}
                  >
                    <span
                      className="inline-flex w-4 h-4 rounded items-center justify-center text-[9px] font-serif text-white"
                      style={{ backgroundColor: m.color }}
                      aria-hidden
                    >
                      {m.icon}
                    </span>
                    {m.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-ink-500 mt-2 leading-relaxed">{meta.hint}</p>
          </div>

          {/* workspace */}
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">
              Workspace 标识
              <span className="text-ink-400 font-normal ml-1">
                ({platform === 'slack' && 'Slack team_id'}
                {platform === 'discord' && 'Discord guild_id'}
                {platform === 'lark' && 'Lark tenant_key'})
              </span>
            </label>
            <input
              type="text"
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
              placeholder="可留空 — 留空则按平台第一条启用集成匹配"
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            />
          </div>

          {/* signing secret */}
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">
              {meta.secretLabel}
              <span className="text-claude-orange ml-0.5">*</span>
            </label>
            <input
              type="password"
              value={signingSecret}
              autoFocus
              onChange={(e) => setSigningSecret(e.target.value)}
              placeholder="粘贴 secret — 服务端会用 AES-256-GCM 加密"
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 font-mono placeholder:text-ink-400 placeholder:font-sans focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            />
            <p className="text-[11px] text-ink-400 mt-1">
              至少 8 个字符。保存后仅显示前/后 4 字符的预览。
            </p>
          </div>

          {/* bot token */}
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">{meta.tokenLabel}</label>
            <input
              type="password"
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder="可选 — 用于发回 Agent 的回复"
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 font-mono placeholder:text-ink-400 placeholder:font-sans focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            />
            <p className="text-[11px] text-ink-400 mt-1">
              不填则 Agent 仅记录事件、不回复消息。
            </p>
          </div>

          {/* runtime override */}
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">默认 Agent 运行时</label>
            <input
              type="text"
              value={defaultAgentRuntime}
              onChange={(e) => setDefaultAgentRuntime(e.target.value)}
              placeholder="留空使用全局默认 (例如 anthropic / mock)"
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            />
          </div>
        </div>
        <div className="px-5 py-4 border-t border-cream-300 flex justify-end gap-2">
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
            {submitting ? '保存中…' : '保存集成'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────── small bits ─────────────────────────── */

function Chip({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'neutral' | 'success' | 'warn' | 'muted';
}) {
  const palette =
    tone === 'success'
      ? 'text-emerald-700'
      : tone === 'warn'
        ? 'text-amber-700'
        : tone === 'muted'
          ? 'text-ink-500'
          : 'text-ink-700';
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border bg-white border-cream-400 ${palette}`}
    >
      <span>{label}</span>
      <span className="opacity-70">{value}</span>
    </span>
  );
}

function StatusPill({ status }: { status: ChatEvent['status'] }) {
  if (status === 'replied') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        已回复
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] rounded-full bg-claude-50 text-claude-700 border border-claude-200">
        失败
      </span>
    );
  }
  if (status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] rounded-full bg-amber-50 text-amber-700 border border-amber-200">
        处理中
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] rounded-full bg-cream-100 text-ink-500 border border-cream-300">
      排队中
    </span>
  );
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
