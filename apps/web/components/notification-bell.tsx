'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { notificationApi, Notification, fmtDateTime } from '@/lib/api-ext';
import { getToken } from '@/lib/api';
import { consumeNotificationStream } from '@/lib/notification-stream';

const KIND_ICON: Record<string, string> = {
  info: 'ℹ️', success: '✅', warning: '⚠️', error: '❌',
  campaign: '📧', workflow: '⚙️', billing: '💳', system: '🔔',
  agent: '🤖', integration: '🔌',
};

const KIND_TINT: Record<string, string> = {
  info: 'bg-sky-50 text-sky-700',
  success: 'bg-emerald-50 text-emerald-700',
  warning: 'bg-amber-50 text-amber-700',
  error: 'bg-red-50 text-red-700',
  campaign: 'bg-purple-50 text-purple-700',
  workflow: 'bg-indigo-50 text-indigo-700',
  billing: 'bg-claude-50 text-claude-700',
  system: 'bg-cream-200 text-ink-600',
  agent: 'bg-claude-100 text-claude-700',
  integration: 'bg-teal-50 text-teal-700',
};

/**
 * 通知分组标签 —— 把后端 kind 折叠成 4 个用户面向的“来源组”.
 * 与 spec 里 “Agent / Billing / Workflow / Integration” 对应.
 * 未识别的 kind 落到 `system`,保证永远有一个组兜底.
 */
const GROUP_OF: Record<string, 'agent' | 'billing' | 'workflow' | 'integration' | 'system'> = {
  agent: 'agent',
  campaign: 'agent',
  info: 'system',
  success: 'system',
  warning: 'system',
  error: 'system',
  system: 'system',
  billing: 'billing',
  workflow: 'workflow',
  integration: 'integration',
};

const GROUP_LABEL: Record<string, string> = {
  agent: 'Agent · 智能体',
  workflow: 'Workflow · 工作流',
  billing: 'Billing · 计费',
  integration: 'Integration · 集成',
  system: 'System · 系统',
};

const GROUP_ORDER: Array<'agent' | 'workflow' | 'billing' | 'integration' | 'system'> = [
  'agent', 'workflow', 'billing', 'integration', 'system',
];

type ChipKey = 'all' | 'unread' | 'saved';

interface SnoozeEntry { until: number; }

const SAVED_LS_KEY = 'neptune.notif.saved.v1';
const SNOOZE_LS_KEY = 'neptune.notif.snooze.v1';
const ARCHIVE_LS_KEY = 'neptune.notif.archive.v1';

function readLS<T>(k: string, fallback: T): T {
  try {
    if (typeof window === 'undefined') return fallback;
    const raw = window.localStorage.getItem(k);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch { return fallback; }
}
function writeLS(k: string, v: unknown) {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(k, JSON.stringify(v));
  } catch { /* quota / private mode */ }
}

/**
 * 通知铃铛 —— 顶栏图标 + 未读红点 + 下拉面板.
 *
 * 数据流:
 *   1) 挂载时立即拉一次 unread-count（HTTP）作为冷启动渲染源
 *   2) 前台通过带 Authorization 请求头的 SSE 订阅服务端 push
 *   3) 客户端本地维护 saved / snooze / archive 状态（localStorage 持久化）—
 *      后端目前没有这些字段的写接口,先在前端模拟,后端补齐后只需替换持久化层.
 *
 * 键盘:
 *   j / ↓  下一条     k / ↑  上一条
 *   Enter   打开当前    E      归档（5s 内可撤销）
 *   H       snooze 1h   M      标记已读/未读
 *   S       保存/取消保存
 *   /       聚焦搜索框   Esc    关闭面板
 */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<Notification[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [pulse, setPulse] = useState(false);

  // 客户端 overlay 状态 ——————————————————
  const [savedIds, setSavedIds] = useState<Record<string, true>>({});
  const [snoozed, setSnoozed] = useState<Record<string, SnoozeEntry>>({});
  const [archivedIds, setArchivedIds] = useState<Record<string, true>>({});

  // 过滤 / 搜索 ——————————————————————————
  const [chip, setChip] = useState<ChipKey>('all');
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // 撤销 toast —————————————————————————
  const [undo, setUndo] = useState<null | {
    kind: 'archive' | 'mark-all';
    label: string;
    snapshot: Notification[];
    snapshotUnread: number;
    expiresAt: number;
  }>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 真正持有 SSE / DOM ref ————————————————
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const snoozeSweepTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── 本地持久化 hydrate ─────────────────────
  useEffect(() => {
    setSavedIds(readLS<Record<string, true>>(SAVED_LS_KEY, {}));
    setSnoozed(readLS<Record<string, SnoozeEntry>>(SNOOZE_LS_KEY, {}));
    setArchivedIds(readLS<Record<string, true>>(ARCHIVE_LS_KEY, {}));
  }, []);

  // snooze 到期自动唤醒（每 30s 扫一次,过期 → 删除并轻微脉冲）
  useEffect(() => {
    if (snoozeSweepTimerRef.current) return;
    snoozeSweepTimerRef.current = setInterval(() => {
      setSnoozed((prev) => {
        const now = Date.now();
        let changed = false;
        const next: Record<string, SnoozeEntry> = {};
        for (const [id, entry] of Object.entries(prev)) {
          if (entry.until > now) next[id] = entry; else changed = true;
        }
        if (changed) {
          writeLS(SNOOZE_LS_KEY, next);
          setPulse(true);
          setTimeout(() => setPulse(false), 1200);
          return next;
        }
        return prev;
      });
    }, 30_000);
    return () => {
      if (snoozeSweepTimerRef.current) {
        clearInterval(snoozeSweepTimerRef.current);
        snoozeSweepTimerRef.current = null;
      }
    };
  }, []);

  const loadCount = useCallback(() => {
    notificationApi.unreadCount().then((r) => setUnread(r.count)).catch(() => {});
  }, []);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const list = await notificationApi.list(false, 30);
      setItems(list);
    } catch {
      // toast 错误对铃铛来说太吵,忽略
    } finally {
      setLoadingList(false);
    }
  }, []);

  // ── SSE 连接生命周期 ──────────────────────────────────
  useEffect(() => {
    let disposed = false;
    let controller: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pulseTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const visible = () => !disposed && document.visibilityState === 'visible';
    const stopTimers = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pollTimer) clearInterval(pollTimer);
      reconnectTimer = null;
      pollTimer = null;
    };
    const pause = () => {
      stopTimers();
      controller?.abort();
      controller = null;
      if (pulseTimer) clearTimeout(pulseTimer);
      pulseTimer = null;
      if (!disposed) { setStreaming(false); setPulse(false); }
    };
    const refreshCount = () => {
      if (!visible()) return;
      notificationApi.unreadCount().then((result) => {
        if (visible()) setUnread(result.count);
      }).catch(() => {});
    };
    const connect = () => {
      if (!visible() || controller) return;
      const token = getToken();
      if (!token) return;
      const current = new AbortController();
      controller = current;
      const isCurrent = () => visible() && controller === current && !current.signal.aborted;
      const disconnected = () => {
        if (!isCurrent()) return;
        controller = null;
        setStreaming(false);
        if (pulseTimer) clearTimeout(pulseTimer);
        pulseTimer = null;
        setPulse(false);
        const delay = [1000, 2000, 5000, 15000][Math.min(attempts++, 3)];
        reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, delay);
        if (!pollTimer) pollTimer = setInterval(refreshCount, 60_000);
      };
      void consumeNotificationStream(token, current.signal, ({ event, data: raw }) => {
        if (!isCurrent()) return;
        if (event === 'ready') {
          setStreaming(true);
          attempts = 0;
          if (pollTimer) clearInterval(pollTimer);
          pollTimer = null;
          return;
        }
        try {
          if (event === 'unread-count') {
            const data = JSON.parse(raw) as { count: number };
            if (Number.isFinite(data.count)) setUnread(Math.max(0, data.count));
          } else if (event === 'notification') {
            const data = JSON.parse(raw) as Notification;
            if (typeof data.id !== 'string') return;
            setUnread((prev) => prev + 1);
            setItems((prev) => prev.some((n) => n.id === data.id) ? prev : [{ ...data, read: false }, ...prev].slice(0, 50));
            setPulse(true);
            if (pulseTimer) clearTimeout(pulseTimer);
            pulseTimer = setTimeout(() => { pulseTimer = null; if (isCurrent()) setPulse(false); }, 1200);
          }
        } catch { /* Ignore malformed events; the connection remains usable. */ }
      }).then(disconnected, disconnected);
    };
    const onVisibility = () => {
      if (visible()) { refreshCount(); connect(); } else pause();
    };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      pause();
    };
  }, []);

  // 当下拉打开 → 拉最新 30 条
  useEffect(() => {
    if (open) {
      loadList();
      setActiveIdx(0);
    }
  }, [open, loadList]);

  // 点击下拉外部 → 关闭
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  // ── overlay 操作 ────────────────────────────────────
  const toggleSave = useCallback((id: string) => {
    setSavedIds((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id]; else next[id] = true;
      writeLS(SAVED_LS_KEY, next);
      return next;
    });
  }, []);

  const snoozeFor = useCallback((id: string, ms: number) => {
    setSnoozed((prev) => {
      const next = { ...prev, [id]: { until: Date.now() + ms } };
      writeLS(SNOOZE_LS_KEY, next);
      return next;
    });
  }, []);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const archiveOne = useCallback((n: Notification) => {
    setArchivedIds((prev) => {
      const next = { ...prev, [n.id]: true as const };
      writeLS(ARCHIVE_LS_KEY, next);
      return next;
    });
    clearUndoTimer();
    setUndo({
      kind: 'archive',
      label: `已归档「${n.title.slice(0, 24)}${n.title.length > 24 ? '…' : ''}」`,
      snapshot: [n],
      snapshotUnread: unread,
      expiresAt: Date.now() + 5000,
    });
    undoTimerRef.current = setTimeout(() => setUndo(null), 5000);
  }, [unread, clearUndoTimer]);

  const undoLast = useCallback(() => {
    if (!undo) return;
    if (undo.kind === 'archive') {
      setArchivedIds((prev) => {
        const next = { ...prev };
        for (const n of undo.snapshot) delete next[n.id];
        writeLS(ARCHIVE_LS_KEY, next);
        return next;
      });
    } else if (undo.kind === 'mark-all') {
      // 把快照里原本未读的还原成未读
      setItems((prev) => prev.map((n) => {
        const snap = undo.snapshot.find((s) => s.id === n.id);
        return snap ? { ...n, read: snap.read } : n;
      }));
      setUnread(undo.snapshotUnread);
      // 注意:这一步不调后端回滚,后端已经在 markAllRead 里改过状态.
      // 我们这里只在前端把红点先还原回去,等用户下次刷新会再同步.
      // 真实生产应当提供 /mark-unread bulk 接口.
    }
    clearUndoTimer();
    setUndo(null);
  }, [undo, clearUndoTimer]);

  const markRead = useCallback(async (id: string) => {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnread((prev) => Math.max(0, prev - 1));
    try {
      await notificationApi.markRead([id]);
    } catch {
      loadCount();
    }
  }, [loadCount]);

  const toggleReadLocal = useCallback((id: string) => {
    const target = items.find((n) => n.id === id);
    if (!target) return;
    if (target.read) {
      // 仅前端置为未读（无后端接口）—— 让 hjkl 流畅,不修红点
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: false } : n)));
    } else {
      markRead(id);
    }
  }, [items, markRead]);

  const markAll = useCallback(async () => {
    const snapshot = items.map((n) => ({ ...n }));
    const prevUnread = unread;
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnread(0);
    clearUndoTimer();
    setUndo({
      kind: 'mark-all',
      label: `已标记 ${prevUnread} 条为已读`,
      snapshot,
      snapshotUnread: prevUnread,
      expiresAt: Date.now() + 5000,
    });
    undoTimerRef.current = setTimeout(() => setUndo(null), 5000);
    try {
      await notificationApi.markAllRead();
    } catch {
      loadCount();
    }
  }, [items, unread, loadCount, clearUndoTimer]);

  const onItemClick = useCallback((n: Notification) => {
    if (!n.read) markRead(n.id);
    if (n.actionUrl) {
      if (n.actionUrl.startsWith('/')) {
        window.location.href = n.actionUrl;
      } else {
        window.open(n.actionUrl, '_blank', 'noopener,noreferrer');
      }
    }
  }, [markRead]);

  // ── 派生:过滤 + 搜索 + 分组 ──────────────────────────
  const visible = useMemo(() => {
    const now = Date.now();
    const q = query.trim().toLowerCase();
    return items.filter((n) => {
      if (archivedIds[n.id]) return false;
      const sn = snoozed[n.id];
      if (sn && sn.until > now) return false;
      if (chip === 'unread' && n.read) return false;
      if (chip === 'saved' && !savedIds[n.id]) return false;
      if (q) {
        const hay = `${n.title} ${n.body ?? ''} ${n.kind}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, archivedIds, snoozed, chip, savedIds, query]);

  // 选中索引不能越界
  useEffect(() => {
    if (activeIdx >= visible.length) setActiveIdx(Math.max(0, visible.length - 1));
  }, [visible.length, activeIdx]);

  const grouped = useMemo(() => {
    const g: Record<string, Notification[]> = {};
    for (const n of visible) {
      const key = GROUP_OF[n.kind] ?? 'system';
      (g[key] ||= []).push(n);
    }
    return g;
  }, [visible]);

  // ── 键盘 ─────────────────────────────────────────────
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // 搜索框聚焦时把键交还输入
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA';
      if (e.key === 'Escape') { setOpen(false); return; }
      if (isTyping) return;

      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(visible.length - 1, i + 1));
        return;
      }
      if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
        return;
      }
      const n = visible[activeIdx];
      if (!n) return;
      if (e.key === 'Enter') { e.preventDefault(); onItemClick(n); return; }
      if (e.key === 'e' || e.key === 'E') { e.preventDefault(); archiveOne(n); return; }
      if (e.key === 'h' || e.key === 'H') { e.preventDefault(); snoozeFor(n.id, 60 * 60 * 1000); return; }
      if (e.key === 's' || e.key === 'S') { e.preventDefault(); toggleSave(n.id); return; }
      if (e.key === 'm' || e.key === 'M') { e.preventDefault(); toggleReadLocal(n.id); return; }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, visible, activeIdx, onItemClick, archiveOne, snoozeFor, toggleSave, toggleReadLocal]);

  // 滚动跟随选中项
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  // ── 派生数字 ────────────────────────────────────────
  const savedCount = useMemo(
    () => items.filter((n) => savedIds[n.id] && !archivedIds[n.id]).length,
    [items, savedIds, archivedIds],
  );

  const groupUnread = useCallback((key: string) => {
    const list = grouped[key] || [];
    return list.reduce((acc, n) => acc + (n.read ? 0 : 1), 0);
  }, [grouped]);

  // ── snooze 弹层 ─────────────────────────────────────
  const [snoozeFor_, setSnoozeOpenFor] = useState<string | null>(null);
  const tomorrow9amMs = useCallback(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.getTime() - Date.now();
  }, []);

  // 渲染单条 ——————————————————————————————
  const renderItem = (n: Notification, idx: number) => {
    const isActive = idx === activeIdx;
    const saved = !!savedIds[n.id];
    return (
      <div
        key={n.id}
        data-idx={idx}
        className={`relative border-b border-cream-200 last:border-b-0 transition-colors ${
          isActive ? 'bg-claude-50/60 ring-1 ring-inset ring-claude-200' : 'hover:bg-cream-50'
        } ${n.read ? 'opacity-60' : ''}`}
      >
        <button
          type="button"
          className="w-full text-left px-4 py-3 cursor-pointer"
          onClick={() => { setActiveIdx(idx); onItemClick(n); }}
          onMouseEnter={() => setActiveIdx(idx)}
        >
          <div className="flex items-start gap-2">
            <span
              className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-sm ${KIND_TINT[n.kind] ?? 'bg-cream-200 text-ink-600'}`}
              aria-hidden
            >
              {KIND_ICON[n.kind] ?? '🔔'}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-ink-900 flex items-center gap-1.5">
                <span className="truncate">{n.title}</span>
                {!n.read && (
                  <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-claude-orange" />
                )}
                {saved && <span className="shrink-0 text-[10px] text-claude-orange" aria-label="已收藏">★</span>}
              </div>
              {n.body && (
                <div className="text-xs text-ink-600 mt-0.5 line-clamp-2">{n.body}</div>
              )}
              <div className="text-[11px] text-ink-400 mt-1 flex items-center gap-1.5">
                <span>{fmtDateTime(n.createdAt)}</span>
                {n.actionUrl && (
                  <span className="text-claude-orange opacity-70">·  打开 →</span>
                )}
              </div>
            </div>
          </div>
        </button>
        {/* hover / active 时显示行内操作 */}
        <div
          className={`absolute right-2 top-2 flex items-center gap-1 transition-opacity ${
            isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); toggleSave(n.id); }}
            className={`text-[11px] px-1.5 py-0.5 rounded hover:bg-cream-200 ${saved ? 'text-claude-orange' : 'text-ink-400'}`}
            title="保存 (S)"
          >★</button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setSnoozeOpenFor(snoozeFor_ === n.id ? null : n.id); }}
            className="text-[11px] px-1.5 py-0.5 rounded hover:bg-cream-200 text-ink-400"
            title="稍后提醒 (H)"
          >⏰</button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); archiveOne(n); }}
            className="text-[11px] px-1.5 py-0.5 rounded hover:bg-cream-200 text-ink-400"
            title="归档 (E)"
          >🗑</button>
        </div>
        {snoozeFor_ === n.id && (
          <div className="absolute right-2 top-9 z-10 bg-white border border-cream-300 rounded-lg shadow-soft text-xs p-1 flex flex-col min-w-[120px]">
            <button
              className="text-left px-2 py-1 hover:bg-cream-100 rounded"
              onClick={(e) => { e.stopPropagation(); snoozeFor(n.id, 60 * 60 * 1000); setSnoozeOpenFor(null); }}
            >1 小时后</button>
            <button
              className="text-left px-2 py-1 hover:bg-cream-100 rounded"
              onClick={(e) => { e.stopPropagation(); snoozeFor(n.id, 4 * 60 * 60 * 1000); setSnoozeOpenFor(null); }}
            >4 小时后</button>
            <button
              className="text-left px-2 py-1 hover:bg-cream-100 rounded"
              onClick={(e) => { e.stopPropagation(); snoozeFor(n.id, tomorrow9amMs()); setSnoozeOpenFor(null); }}
            >明天 9:00</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="relative flex h-9 w-9 items-center justify-center rounded-full text-ink-700 hover:bg-cream-200 transition-colors"
        aria-label="通知"
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <Bell size={18} strokeWidth={1.9} className={pulse ? 'animate-bounce' : ''} aria-hidden="true" />
        {unread > 0 && (
          <>
            {/* 涟漪光晕 —— 仅未读 > 0 时活着 */}
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 rounded-full bg-red-500/50 animate-ping"
            />
            <span
              className="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-[10px] rounded-full min-w-[16px] h-4 flex items-center justify-center px-1 shadow-soft"
              aria-live="polite"
            >
              {unread > 99 ? '99+' : unread}
            </span>
          </>
        )}
        {streaming && (
          <span
            aria-hidden
            title="实时已连接"
            className="absolute bottom-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-emerald-500"
          />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="通知"
          className="absolute right-0 mt-3 w-[calc(100vw-2rem)] sm:w-[28rem] bg-white border border-white/80 rounded-[24px] shadow-card z-50 max-h-[min(560px,80dvh)] overflow-hidden flex flex-col"
        >
          {/* 顶部:标题 + 实时 / 离线 + 全部已读 + 刷新 + 设置齿轮 */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-cream-300">
            <div className="flex items-center gap-2">
              <span className="font-medium text-sm text-ink-900">
                通知{unread > 0 && ` (${unread})`}
              </span>
              {streaming ? (
                <span
                  className="inline-flex items-center gap-1 text-[10px] text-emerald-600"
                  title="服务端实时推送中"
                >
                  <span className="w-1 h-1 rounded-full bg-emerald-500" />
                  实时
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 text-[10px] text-ink-400"
                  title="未连接到实时通道,正在使用轮询兜底"
                >
                  <span className="w-1 h-1 rounded-full bg-ink-300" />
                  离线
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {unread > 0 && (
                <button
                  onClick={markAll}
                  className="text-xs text-claude-orange hover:underline"
                  title="标记全部已读 (Shift+Cmd+A)"
                >
                  全部已读
                </button>
              )}
              <button
                onClick={() => loadList()}
                className="text-xs text-ink-400 hover:text-ink-700"
                title="刷新"
                aria-label="刷新通知"
              >↻</button>
              <a
                href="/settings/notifications"
                className="text-xs text-ink-400 hover:text-claude-orange"
                title="通知设置"
                aria-label="通知设置"
              >⚙</a>
            </div>
          </div>

          {/* 搜索 + 过滤 chips */}
          <div className="px-3 pt-2 pb-2 border-b border-cream-200 space-y-2">
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索通知（按 / 聚焦）"
              className="w-full text-xs px-2.5 py-1.5 rounded-md border border-cream-300 bg-cream-50 placeholder:text-ink-300 focus:outline-none focus:border-claude-orange focus:bg-white transition-colors"
            />
            <div className="flex items-center gap-1.5 text-[11px]">
              {([
                ['all', '全部', items.filter((n) => !archivedIds[n.id]).length],
                ['unread', '未读', unread],
                ['saved', '已收藏', savedCount],
              ] as Array<[ChipKey, string, number]>).map(([key, label, count]) => (
                <button
                  key={key}
                  onClick={() => setChip(key)}
                  className={`px-2 py-0.5 rounded-full border transition-colors ${
                    chip === key
                      ? 'bg-claude-orange text-white border-claude-orange'
                      : 'bg-white text-ink-600 border-cream-300 hover:border-claude-orange/60'
                  }`}
                >
                  {label}
                  {count > 0 && (
                    <span className={`ml-1 ${chip === key ? 'opacity-90' : 'text-ink-400'}`}>{count}</span>
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* 列表 —— 按 source 分组渲染 */}
          <div ref={listRef} className="flex-1 overflow-y-auto group">
            {loadingList && items.length === 0 ? (
              <div className="py-12 text-center text-sm text-ink-400">
                <div className="inline-block w-4 h-4 border-2 border-claude-orange border-t-transparent rounded-full animate-spin mr-2 align-middle" />
                加载中…
              </div>
            ) : visible.length === 0 ? (
              <div className="py-14 text-center text-sm text-ink-500 flex flex-col items-center gap-2">
                <span className="text-3xl" aria-hidden>✨</span>
                <span className="font-medium text-ink-700">你已经看完所有通知</span>
                <span className="text-[11px] text-ink-400">
                  {chip === 'unread' ? '没有未读消息了' : chip === 'saved' ? '还没有收藏的通知' : '稍后再回来看看吧'}
                </span>
              </div>
            ) : (
              (() => {
                let runningIdx = 0;
                return GROUP_ORDER.filter((g) => grouped[g]?.length).map((g) => {
                  const list = grouped[g];
                  const isCollapsed = !!collapsed[g];
                  const groupUnreadCount = groupUnread(g);
                  const header = (
                    <button
                      type="button"
                      onClick={() => setCollapsed((p) => ({ ...p, [g]: !p[g] }))}
                      className="w-full sticky top-0 z-[1] bg-cream-50/95 backdrop-blur px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-500 flex items-center justify-between border-b border-cream-200"
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="text-ink-400">{isCollapsed ? '▸' : '▾'}</span>
                        <span>{GROUP_LABEL[g]}</span>
                        {groupUnreadCount > 0 && (
                          <span className="bg-claude-orange/15 text-claude-orange rounded-full px-1.5 py-px text-[10px]">
                            {groupUnreadCount}
                          </span>
                        )}
                      </span>
                      <span className="text-ink-400 normal-case font-normal">{list.length}</span>
                    </button>
                  );
                  return (
                    <div key={g}>
                      {header}
                      {!isCollapsed && list.map((n) => renderItem(n, runningIdx++))}
                    </div>
                  );
                });
              })()
            )}
          </div>

          {/* 撤销 toast —— 浮在列表底部上方 */}
          {undo && (
            <div className="absolute left-3 right-3 bottom-12 bg-ink-900 text-white text-xs rounded-lg px-3 py-2 flex items-center justify-between shadow-soft">
              <span>{undo.label}</span>
              <button
                onClick={undoLast}
                className="text-white hover:underline ml-3"
              >
                撤销
              </button>
            </div>
          )}

          {/* 底部:键盘提示 + 设置入口 */}
          <div className="px-4 py-2 border-t border-cream-300 flex items-center justify-between">
            <span className="text-[10px] text-ink-400 hidden sm:inline">
              j/k 移动 · Enter 打开 · E 归档 · H 暂停 · S 收藏 · / 搜索
            </span>
            <a
              href="/settings/notifications"
              className="text-[11px] text-ink-500 hover:text-claude-orange ml-auto"
            >
              查看全部 →
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
