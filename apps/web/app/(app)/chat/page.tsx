'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Bot,
  Copy,
  GitFork,
  MessageSquare,
  MessageSquarePlus,
  MessagesSquare,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AgentChat } from '@/components/agent/agent-chat';
import { api } from '@/lib/api';
import { attachModalLayer } from '@/lib/modal-layer';
import { confirmDialog } from '@/components/ui/confirm-dialog';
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
  const refreshController = useRef<AbortController | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [conversationDrawerOpen, setConversationDrawerOpen] = useState(false);
  const [conversationQuery, setConversationQuery] = useState('');
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerOverlayRef = useRef<HTMLButtonElement>(null);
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
  const [chatBusy, setChatBusy] = useState(false);
  const [forks, setForks] = useState<Array<{ id: string; title: string | null; createdAt: string }>>([]);

  const closeConversationDrawer = useCallback(() => {
    setConversationDrawerOpen(false);
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    refreshController.current?.abort();
    const controller = new AbortController();
    refreshController.current = controller;
    try {
      const list = await api.listConversations(controller.signal);
      if (!controller.signal.aborted && seq === refreshSeq.current) setConversations(list as any);
    } catch {
      // ignore
    } finally {
      if (!controller.signal.aborted && seq === refreshSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => refreshController.current?.abort();
  }, [refresh]);
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('c');
    if (requested) {
      setActiveId(requested);
      setMounted({ id: requested, seq: 1 });
    }
  }, []);

  useEffect(() => {
    if (!conversationDrawerOpen || !drawerRef.current || !drawerOverlayRef.current) return;
    const detachLayer = attachModalLayer(
      drawerRef.current,
      drawerOverlayRef.current,
      closeConversationDrawer,
      drawerCloseRef.current,
    );

    const desktopQuery = window.matchMedia('(min-width: 1024px)');
    const handleDesktopChange = (event: MediaQueryListEvent) => {
      if (event.matches) closeConversationDrawer();
    };

    desktopQuery.addEventListener('change', handleDesktopChange);

    return () => {
      desktopQuery.removeEventListener('change', handleDesktopChange);
      detachLayer();
    };
  }, [closeConversationDrawer, conversationDrawerOpen]);

  // 拉取当前对话的所有 fork 分支
  useEffect(() => {
    const controller = new AbortController();
    setForks([]);
    if (!activeId) { setForks([]); return; }
    api.listForks(activeId, controller.signal)
      .then((rows) => { if (!controller.signal.aborted) setForks(rows); })
      .catch(() => { if (!controller.signal.aborted) setForks([]); });
    return () => controller.abort();
  }, [activeId]);

  const handleConversationCreated = useCallback((id: string) => {
    setActiveId(id);
    closeConversationDrawer();
    void refresh();
  }, [closeConversationDrawer, refresh]);

  // select an existing conversation: highlight it AND (re)mount the chat to load its history.
  const selectConversation = useCallback(async (id: string) => {
    if (id === activeId) {
      closeConversationDrawer();
      return;
    }
    if (chatBusy && !(await confirmDialog({
      title: '停止当前执行并切换会话？',
      body: '切换会停止正在生成的回复。未发送的草稿和附件会保留。',
      confirmText: '停止并切换',
      danger: true,
    }))) return;
    setActiveId(id);
    setMounted((m) => ({ id, seq: m.seq + 1 }));
    closeConversationDrawer();
  }, [activeId, chatBusy, closeConversationDrawer]);

  // New chat: reset highlight + force a fresh empty mount (seq bump remounts even from 'new').
  const handleNew = async () => {
    if (chatBusy && !(await confirmDialog({
      title: '停止当前执行并新建会话？',
      body: '新建会话会停止正在生成的回复。未发送的草稿和附件会保留。',
      confirmText: '停止并新建',
      danger: true,
    }))) return;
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

  const filteredConversations = conversations.filter((conversation) =>
    (conversation.title || '新对话').toLocaleLowerCase().includes(conversationQuery.trim().toLocaleLowerCase()),
  );

  const renderConversationSidebar = () => (
    <>
        <div className="px-4 pb-3 pt-5">
          <div className="mb-4 flex items-center justify-between gap-3 px-1">
            <div>
              <div className="text-sm font-semibold text-ink-900">我的会话</div>
              <div className="mt-1 text-[11px] text-ink-400">{conversations.length} 个任务 · 随时继续</div>
            </div>
            <button
              type="button"
              onClick={handleNew}
              aria-label="新建对话"
              title="新建对话"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-ink-900 text-white shadow-soft hover:bg-ink-800"
            >
              <MessageSquarePlus size={17} aria-hidden="true" />
            </button>
          </div>
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" size={15} aria-hidden="true" />
            <span className="sr-only">搜索会话</span>
            <input
              value={conversationQuery}
              onChange={(event) => setConversationQuery(event.target.value)}
              placeholder="搜索会话"
              className="material-inset h-10 w-full rounded-full border border-transparent pl-8 pr-3 text-xs text-ink-800 outline-none placeholder:text-ink-400 focus:border-claude-500 focus:shadow-ringClaude"
            />
          </label>
        </div>

        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={handleNew}
            className="flex h-10 w-full items-center gap-2 rounded-2xl px-3 text-left text-sm font-medium text-ink-700 hover:bg-cream-200 hover:text-ink-900"
          >
            <MessageSquarePlus size={16} className="text-ink-400" aria-hidden="true" />
            新建对话
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {loading && <div className="inline-flex items-center gap-2 px-2 py-3 text-xs text-ink-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-claude-500" />正在同步任务…</div>}
          {!loading && filteredConversations.length === 0 && (
            <div className="px-3 py-12 text-center text-xs text-ink-400">
              <MessageSquare className="mx-auto mb-3 text-ink-300" size={24} aria-hidden="true" />
              {conversationQuery ? '没有匹配的会话' : '还没有会话'}
              <div className="mt-1 text-[11px]">{conversationQuery ? '试试其他关键词' : '新建任务后会显示在这里'}</div>
            </div>
          )}
          {filteredConversations.map((c) => {
            const isActive = activeId === c.id;
            return (
              <div key={c.id} className="group relative mb-1.5">
                <button
                  onClick={() => selectConversation(c.id)}
                  className={`relative w-full rounded-2xl px-3 py-3 text-left text-sm transition-colors ${
                    isActive
                      ? 'tone-lavender font-medium text-ink-900 shadow-soft'
                      : 'text-ink-600 hover:bg-cream-200 hover:text-ink-900'
                  }`}
                >
                  <div className="truncate pr-16">{c.title || '新对话'}</div>
                  {c.lastMessageAt && (
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] font-normal text-ink-400">
                      <span className={`h-1.5 w-1.5 rounded-full ${isActive ? 'bg-claude-500' : 'bg-ink-200'}`} aria-hidden="true" />
                      {formatRelative(c.lastMessageAt)}
                    </div>
                  )}
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleCopyCode(c.id); }}
                  title="复制对话编码（反馈问题时发给技术支持用）"
                  aria-label="复制对话编码"
                  className="absolute right-8 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-400 opacity-0 transition-opacity hover:bg-cream-200 hover:text-ink-800 focus:opacity-100 group-hover:opacity-100 max-lg:opacity-100"
                >
                  <Copy size={13} aria-hidden="true" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleDelete(c.id); }}
                  title="删除对话"
                  aria-label="删除对话"
                  className="absolute right-1 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-400 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 focus:opacity-100 group-hover:opacity-100 max-lg:opacity-100"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
                {/* Fork tree —— 只在 active 时展开当前对话的分支 */}
                {isActive && forks.length > 0 && (
                  <div className="ml-3 mt-1 space-y-0.5 border-l border-cream-400 pl-2">
                    {forks.map((f) => (
                      <button
                        key={f.id}
                        onClick={() => selectConversation(f.id)}
                        className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs text-ink-500 hover:bg-cream-200 hover:text-ink-800"
                        title={`Forked ${formatRelative(f.createdAt)}`}
                      >
                        <GitFork size={12} className="text-claude-600" aria-hidden="true" />{f.title || '分支'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mx-4 border-t border-cream-300 px-1 py-4 text-[11px] text-ink-400">每一个想法，都值得被记住。</div>
    </>
  );

  const activeConversationTitle = conversations.find((conversation) => conversation.id === activeId)?.title || '新对话';

  return (
    <main className="flex h-full min-h-0 gap-3 overflow-hidden bg-cream-100 p-2 sm:p-3">
      {/* Desktop conversation sidebar */}
      <aside className="material-card hidden w-[248px] shrink-0 flex-col overflow-hidden rounded-[24px] lg:flex">
        {renderConversationSidebar()}
      </aside>

      {conversationDrawerOpen && (
        <div className="lg:hidden">
          <button
            ref={drawerOverlayRef}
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
            tabIndex={-1}
            className="fixed inset-y-3 left-3 z-[120] flex w-[min(20rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-[24px] bg-white text-ink-700 shadow-card"
          >
            <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-cream-400 px-4">
              <div id={drawerTitleId} className="min-w-0 text-sm font-semibold text-ink-900">
                Agent 任务
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                onClick={closeConversationDrawer}
                aria-label="关闭会话列表"
                title="关闭会话列表"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-ink-500 hover:bg-cream-200 hover:text-ink-900"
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
      <div className="material-card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[24px]">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-cream-300/60 px-4 sm:px-6">
          <button
            ref={drawerTriggerRef}
            type="button"
            onClick={() => setConversationDrawerOpen(true)}
            aria-expanded={conversationDrawerOpen}
            aria-controls="conversation-drawer"
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-cream-400 bg-white px-3 text-sm font-medium text-ink-700 shadow-soft hover:border-ink-300 hover:text-ink-900 lg:hidden"
          >
            <MessagesSquare aria-hidden="true" size={17} strokeWidth={2} />
            会话
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="tone-lavender hidden h-8 w-8 items-center justify-center rounded-xl text-ink-800 lg:inline-flex"><Bot size={16} aria-hidden="true" /></span>
            <span className="min-w-0 truncate text-sm font-medium text-ink-800">{activeConversationTitle}</span>
            <span className={`${chatBusy ? 'tone-butter text-amber-800' : 'tone-mint text-ink-600'} hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] sm:inline-flex`}>
              <span className={`h-1.5 w-1.5 rounded-full ${chatBusy ? 'animate-pulse bg-amber-500' : 'bg-emerald-500'}`} aria-hidden="true" />
              {chatBusy ? '执行中' : '就绪'}
            </span>
          </div>
          {activeId && <Link href={`/knowledge-graph?c=${encodeURIComponent(activeId)}`} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-cream-400 px-3 text-xs text-ink-600 hover:bg-cream-100"><GitFork size={13} aria-hidden />知识图谱</Link>}
          <div className="hidden items-center gap-1.5 text-[11px] text-ink-400 sm:flex">
            <MessagesSquare size={14} aria-hidden="true" />
            {conversations.length} 个任务
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <AgentChat
            key={mounted.id ?? `new-${mounted.seq}`}
            conversationId={mounted.id ?? undefined}
            onConversationCreated={handleConversationCreated}
            onConversationFinished={refresh}
            onBusyChange={setChatBusy}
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
