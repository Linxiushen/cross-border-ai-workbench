'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MessagesSquare, X } from 'lucide-react';
import { AgentChat } from '@/components/agent/agent-chat';
import { api } from '@/lib/api';
import { toast } from '@/components/ui/toast';

interface ConversationSummary {
  id: string;
  title: string | null;
  lastMessageAt: string | null;
  pinned: boolean;
}

export default function ChatPage() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const refreshSeq = useRef(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [conversationDrawerOpen, setConversationDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement>(null);
  const drawerTitleId = useId();
  // `mounted` controls which conversation the <AgentChat> is MOUNTED for (drives key +
  // initial history load). It deliberately does NOT change when a brand-new conversation
  // is created mid-stream — otherwise the key flip would remount AgentChat and throw away
  // the answer that's still streaming (the classic "首条消息发出去没反应" bug). `activeId`
  // (sidebar highlight) still updates on creation; `mounted` only changes on New / 选择.
  const [mounted, setMounted] = useState<{ id: string | null; seq: number }>({ id: null, seq: 0 });
  const [loading, setLoading] = useState(true);
  const [forks, setForks] = useState<Array<{ id: string; title: string | null; createdAt: string }>>([]);

  const closeConversationDrawer = useCallback(() => {
    setConversationDrawerOpen(false);
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    try {
      const list = await api.listConversations();
      if (seq === refreshSeq.current) setConversations(list as any);
    } catch {
      // ignore
    } finally {
      if (seq === refreshSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!conversationDrawerOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => drawerCloseRef.current?.focus(), 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeConversationDrawer();
        return;
      }

      if (event.key !== 'Tab' || !drawerRef.current) return;
      const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const desktopQuery = window.matchMedia('(min-width: 1024px)');
    const handleDesktopChange = (event: MediaQueryListEvent) => {
      if (event.matches) closeConversationDrawer();
    };

    document.addEventListener('keydown', handleKeyDown);
    desktopQuery.addEventListener('change', handleDesktopChange);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      desktopQuery.removeEventListener('change', handleDesktopChange);
      drawerTriggerRef.current?.focus();
    };
  }, [closeConversationDrawer, conversationDrawerOpen]);

  // 拉取当前对话的所有 fork 分支
  useEffect(() => {
    if (!activeId) { setForks([]); return; }
    api.listForks(activeId).then((r) => setForks(r as any)).catch(() => setForks([]));
  }, [activeId]);

  // select an existing conversation: highlight it AND (re)mount the chat to load its history.
  const selectConversation = useCallback((id: string) => {
    setActiveId(id);
    setMounted((m) => ({ id, seq: m.seq + 1 }));
    closeConversationDrawer();
  }, [closeConversationDrawer]);

  // New chat: reset highlight + force a fresh empty mount (seq bump remounts even from 'new').
  const handleNew = () => {
    setActiveId(null);
    setMounted((m) => ({ id: null, seq: m.seq + 1 }));
    closeConversationDrawer();
  };

  const handleDelete = useCallback(async (id: string) => {
    if (!confirm('删除这个对话？删除后不可恢复。')) return;
    try {
      await api.deleteConversation(id);
      if (activeId === id) { setActiveId(null); setMounted((m) => ({ id: null, seq: m.seq + 1 })); }
      setConversations((prev) => prev.filter((c) => c.id !== id));
      toast.success('已删除对话');
    } catch (e: any) {
      toast.error(`删除失败: ${e?.message ?? e}`);
    }
  }, [activeId]);

  const handleCopyCode = useCallback(async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      toast.success(`对话编码已复制：${id.slice(0, 8)}…（反馈问题时发给技术支持即可精准定位本条对话）`);
    } catch {
      toast.error(`复制失败，请手动复制：${id}`);
    }
  }, []);

  const renderConversationSidebar = () => (
    <>
        <div className="p-3 border-b border-cream-400/60">
          <button
            type="button"
            onClick={handleNew}
            className="group w-full px-3 py-2.5 rounded-lg font-medium text-sm
                       bg-ink-900 text-cream-50 shadow-soft
                       hover:bg-ink-800 hover:shadow-lift hover:-translate-y-[1px]
                       active:translate-y-0 transition-all duration-150
                       focus-visible:outline-none focus-visible:shadow-ringInk
                       flex items-center justify-center gap-2"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200 group-hover:rotate-90">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            新建对话
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {loading && <div className="px-3 py-2 text-xs text-ink-400 inline-flex items-center gap-1.5"><span className="w-1 h-1 bg-ink-300 rounded-full animate-pulse" />加载中…</div>}
          {!loading && conversations.length === 0 && (
            <div className="px-3 py-10 text-xs text-ink-400 text-center">
              <div className="text-2xl mb-2 opacity-50">💬</div>
              还没有对话
              <div className="mt-1 opacity-70">点上方新建开始</div>
            </div>
          )}
          {conversations.map((c) => {
            const isActive = activeId === c.id;
            return (
              <div key={c.id} className="group relative">
                <button
                  onClick={() => selectConversation(c.id)}
                  className={`relative w-full text-left px-3 py-2.5 rounded-lg mb-0.5 text-sm transition-all duration-150 ${
                    isActive
                      ? 'bg-white text-ink-900 shadow-soft font-medium'
                      : 'text-ink-600 hover:bg-cream-300/40 hover:text-ink-900 hover:translate-x-[1px]'
                  }`}
                >
                  {isActive && (
                    <span aria-hidden className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-claude-orange" />
                  )}
                  <div className="truncate pr-14">{c.title || '新对话'}</div>
                  {c.lastMessageAt && (
                    <div className="text-[11px] text-ink-400 mt-0.5 font-normal">
                      {formatRelative(c.lastMessageAt)}
                    </div>
                  )}
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleCopyCode(c.id); }}
                  title="复制对话编码（反馈问题时发给技术支持用）"
                  aria-label="复制对话编码"
                  className="absolute right-7 top-2 p-1 rounded-md text-ink-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-ink-800 hover:bg-cream-300/60 transition-all"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleDelete(c.id); }}
                  title="删除对话"
                  aria-label="删除对话"
                  className="absolute right-1.5 top-2 p-1 rounded-md text-ink-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-rose-600 hover:bg-rose-50 transition-all"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                </button>
                {/* Fork tree —— 只在 active 时展开当前对话的分支 */}
                {isActive && forks.length > 0 && (
                  <div className="ml-3 mt-0.5 mb-1 border-l border-claude-200 pl-2 space-y-0.5">
                    {forks.map((f) => (
                      <button
                        key={f.id}
                        onClick={() => selectConversation(f.id)}
                        className="block w-full text-left px-2 py-1.5 rounded text-xs text-ink-500 hover:bg-cream-200/60 hover:text-ink-800 transition-colors"
                        title={`Forked ${formatRelative(f.createdAt)}`}
                      >
                        <span className="text-claude-orange mr-1">⑂</span>{f.title || '分支'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="px-4 py-3 border-t border-cream-400/60 text-[10px] uppercase tracking-eyebrow text-ink-400">
          共 <span className="text-ink-600 font-medium tabular-nums">{conversations.length}</span> 个对话
        </div>
    </>
  );

  const activeConversationTitle = conversations.find((conversation) => conversation.id === activeId)?.title || '新对话';

  return (
    <main className="flex h-full min-h-0">
      {/* Desktop conversation sidebar */}
      <aside className="hidden w-64 flex-col border-r border-cream-400/60 bg-gradient-to-b from-cream-200/40 to-cream-100/40 lg:flex">
        {renderConversationSidebar()}
      </aside>

      {conversationDrawerOpen && (
        <div className="lg:hidden">
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭会话列表"
            className="fixed inset-0 z-[115] cursor-default bg-ink-900/40 backdrop-blur-sm"
            onClick={closeConversationDrawer}
          />
          <div
            id="conversation-drawer"
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={drawerTitleId}
            className="fixed inset-y-0 left-0 z-[120] flex w-[min(20rem,calc(100vw-2rem))] flex-col border-r border-cream-400/60 bg-gradient-to-b from-cream-100 to-cream-50 text-ink-700 shadow-card"
          >
            <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-cream-400/60 px-4">
              <div id={drawerTitleId} className="min-w-0 font-serif text-base text-ink-900">
                会话列表
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                onClick={closeConversationDrawer}
                aria-label="关闭会话列表"
                title="关闭会话列表"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-cream-200/70 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
              >
                <X aria-hidden="true" size={18} strokeWidth={2} />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              {renderConversationSidebar()}
            </div>
          </div>
        </div>
      )}

      {/* Chat main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-cream-400/60 bg-cream-100/95 px-3 lg:hidden">
          <button
            ref={drawerTriggerRef}
            type="button"
            onClick={() => setConversationDrawerOpen(true)}
            aria-expanded={conversationDrawerOpen}
            aria-controls="conversation-drawer"
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-cream-400 bg-white px-3 text-sm font-medium text-ink-700 shadow-soft transition-colors hover:border-ink-300 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
          >
            <MessagesSquare aria-hidden="true" size={17} strokeWidth={2} />
            会话
          </button>
          <span className="min-w-0 truncate text-sm text-ink-500">{activeConversationTitle}</span>
        </div>
        <div className="min-h-0 flex-1">
          <AgentChat
            key={mounted.id ?? `new-${mounted.seq}`}
            conversationId={mounted.id ?? undefined}
            onConversationCreated={(id) => {
              setActiveId(id);
              closeConversationDrawer();
              refresh();
            }}
            onConversationFinished={refresh}
          />
        </div>
      </div>
    </main>
  );
}

function formatRelative(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = (now.getTime() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString('zh-CN');
}
