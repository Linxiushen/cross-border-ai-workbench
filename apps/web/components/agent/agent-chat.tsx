'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamAgentConverse } from '@/lib/api';
import { useBalanceStore } from '@/lib/balance-store';
import { FileUploader, type UploadedFile } from '@/components/upload/file-uploader';
import { toast } from '@/components/ui/toast';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { friendlyError } from '@/lib/error-message';
import { MarkdownContent } from '@/components/agent/markdown-content';
import { ReportExporter, shouldShowExporter } from '@/components/agent/report-exporter';
import { InlineProvenanceBadgeFromPayload } from '@/components/agent/tool-result-renderer';
import { DataProvenanceBadge } from '@/components/ui/data-provenance-badge';
import { VideoPlayer } from '@/components/ui/video';
import { extractProvenance } from '@/lib/provenance';
import { LowGroundingBanner, type LowGroundingInfo } from './low-grounding-banner';

type Artifact =
  | { kind: 'image'; url: string; id?: string }
  | { kind: 'video'; url: string; id?: string }
  | { kind: 'text'; text: string }
  | { kind: 'json'; text: string }
  | { kind: 'product_candidates'; data: ProductCandidatesData }
  | { kind: 'listing_draft'; data: ListingDraftData }
  | { kind: 'subagent_result'; data: SubagentResultData };

interface SubagentResultData {
  kind: string;
  kindLabel: string;
  task: string;
  result: string;
  toolCallCount: number;
  durationMs: number;
  model: string;
}

interface ProductCandidate {
  asin: string;
  title: string;
  bsr: number;
  review_count: number;
  rating: number;
  price_usd: number;
  monthly_sales_est: number;
  opportunity_score: number;
}
interface ProductCandidatesData {
  keyword: string;
  marketplace: string;
  stats: { count: number; priceRange: [number, number]; avgRating: number; totalSales: number };
  candidates: ProductCandidate[];
}
interface ListingDraftData {
  marketplace: string;
  title: string;
  bullets: string[];
  description: string;
  searchTerms: string;
  charCount: { title: number; description: number; titleLimit: number; descLimit: number };
}

interface AgentEvent {
  conversationId: string;
  type: string;
  messageId?: string;
  delta?: string;
  toolUseId?: string;
  stepId?: string;
  name?: string;
  input?: any;
  output?: any;
  artifacts?: Artifact[];
  durationMs?: number;
  error?: string;
  stopReason?: string;
  amount?: number;
  balance?: number;
  steps?: Array<{ id: string; tool: string; dependsOn?: string[] }>;
  /** low_grounding 事件字段 —— runtime 在 grounding-judge 不过关时推送 */
  score?: number;
  unsupported?: string[];
  retried?: boolean;
  /** browser_frame 事件字段 —— 浏览器自动化实时画面 */
  sessionId?: string;
  url?: string;
  title?: string;
  action?: string;
  image?: string;
}

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: UploadedFile[];
  /** assistant 内部的工具调用步骤 */
  steps?: AgentStep[];
  /** 规划 DAG */
  plan?: Array<{ id: string; tool: string; dependsOn?: string[]; intent?: string }>;
  /** 规划 step 状态：runtime 通过 plan_step_status 事件实时推送 */
  planStepStatus?: Record<string, 'pending' | 'running' | 'done' | 'skipped' | 'failed'>;
  /** 每个 step 的耗时（ms），仅 done/failed 时填 */
  planStepDurations?: Record<string, number>;
  /** Grounding 警告：runtime fact-check 不过关时填充，UI 渲染 LowGroundingBanner */
  lowGrounding?: LowGroundingInfo;
  /** 内部 critic/grounding 触发静默重答时为 true：丢弃草稿、显示"校对中"，直到修正后的答案开始流式输出 */
  revising?: boolean;
  /** 浏览器自动化"实时画面"最新一帧(browser_frame 事件流入) */
  browserFrame?: { url: string; title: string; image: string; action: string };
  /** Agentic 闭环：本轮结束后的"下一步"建议(suggestions 事件)，点一下即作为下一条消息发出 */
  suggestions?: Array<{ label: string; prompt: string }>;
  done?: boolean;
}

interface AgentStep {
  toolUseId: string;
  name: string;
  input?: any;
  output?: any;
  artifacts?: Artifact[];
  durationMs?: number;
  error?: string;
  status: 'running' | 'done' | 'error';
}

const TOOL_LABEL: Record<string, string> = {
  image_generate: 'AI 作图',
  image_edit: 'AI 改图',
  video_generate: 'AI 生成视频',
  vision_analyze: '看图理解',
  listing_generate: 'Listing 生成',
  product_research: '选品调研',
  competitor_compare: '竞品对比',
  keyword_mining: '关键词挖掘',
  keyword_reverse_asin: '竞品反查词',
  review_summary: '竞品评论分析',
  review_mine: '评论 VOC 挖掘',
  opportunity_scan: '机会扫描',
  web_search: '联网搜索',
  knowledge_search: '知识库检索',
  category_research_run: '品类调研',
  ad_optimize: '广告优化',
  memory_save: '记忆保存',
  memory_recall: '记忆唤回',
  spawn_subagent: '召唤子助手',
};

interface AgentChatProps {
  conversationId?: string;
  onConversationCreated?: (id: string) => void;
  onConversationFinished?: () => void;
}

export function AgentChat({ conversationId: initialId, onConversationCreated, onConversationFinished }: AgentChatProps = {}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<UploadedFile[]>([]);
  const [thinking, setThinking] = useState('');
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | undefined>(initialId);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [memorySuggestions, setMemorySuggestions] = useState<
    Array<{ key: string; value: string; category: string; confidence: number; alreadyExists: boolean }> | null
  >(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const inFlightRef = useRef(false); // 同步在途守卫：挡住同一 tick 的双触发(busy state 是异步的，挡不住)
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!initialId) return;
    setConversationId(initialId);
    setLoadingHistory(true);
    (async () => {
      try {
        const messages = await fetch(`/api/v1/agent/conversations/${initialId}/messages`, {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('neptune.access_token')}`,
          },
        }).then((r) => r.json());
        const loaded: Turn[] = (messages as any[]).map((m) => {
          const c = m.content || {};
          if (m.role === 'user') {
            return {
              id: m.id,
              role: 'user',
              text: c.text ?? '',
              attachments: c.attachments,
              done: true,
            };
          }
          const steps: AgentStep[] = (c.toolResults || []).map((tr: any) => ({
            toolUseId: tr.toolUseId,
            name: tr.name ?? 'tool',
            output: tr.output,
            artifacts: tr.artifacts,
            durationMs: tr.durationMs,
            status: 'done' as const,
          }));
          return {
            id: m.id,
            role: 'assistant',
            text: c.text ?? '',
            steps,
            done: true,
          };
        });
        setTurns(loaded);
      } catch {
        // ignore
      } finally {
        setLoadingHistory(false);
      }
    })();
  }, [initialId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [turns, thinking, busy]);

  // override 是 string 时 = 程序化发送(如点"下一步"建议 chip)；onClick/onKeyDown 传的是事件,被忽略。
  const handleSubmit = useCallback(async (override?: unknown) => {
    const overrideText = typeof override === 'string' ? override : undefined;
    const text = (overrideText ?? input).trim();
    const attachments = overrideText !== undefined ? [] : pendingAttachments;
    if (!text && attachments.length === 0) return;
    if (inFlightRef.current || busy) return; // 闭包里的 busy 是旧值，挡不住同 tick 双击/回车+点击 → 用同步 ref 守
    inFlightRef.current = true;

    const userTurn: Turn = {
      id: crypto.randomUUID(),
      role: 'user',
      text,
      attachments,
      done: true,
    };
    const assistantTurn: Turn = {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: '',
      steps: [],
      done: false,
    };
    setTurns((t) => [...t, userTurn, assistantTurn]);
    if (overrideText === undefined) {
      setInput('');
      setPendingAttachments([]);
    }
    setBusy(true);
    setThinking('');

    let announcedConversationId = conversationId;
    const { cancel } = streamAgentConverse(
      {
        conversationId,
        text,
        attachments: attachments.map((a) => ({
          assetId: a.assetId,
          cdnUrl: a.cdnUrl,
          mimeType: a.mimeType,
        })),
      },
      (event: AgentEvent) => {
        if (event.conversationId && !announcedConversationId) {
          announcedConversationId = event.conversationId;
          setConversationId(event.conversationId);
          onConversationCreated?.(event.conversationId);
        }

        setTurns((prev) => {
          const next = [...prev];
          const turn = next[next.length - 1];
          if (turn.role !== 'assistant') return prev;

          switch (event.type) {
            case 'thinking_delta':
              setThinking((s) => s + (event.delta ?? ''));
              break;
            case 'text_delta':
              setThinking('');
              // 修正后的答案开始流式输出 → 退出"校对中"状态
              if (turn.revising) turn.revising = false;
              turn.text += event.delta ?? '';
              break;
            case 'plan':
              turn.plan = event.steps;
              turn.planStepStatus = Object.fromEntries((event.steps ?? []).map((s: any) => [s.id, 'pending']));
              break;
            case 'plan_step_status': {
              const sid = (event as any).stepId as string;
              turn.planStepStatus = { ...(turn.planStepStatus ?? {}), [sid]: (event as any).status };
              const dur = (event as any).durationMs as number | undefined;
              if (typeof dur === 'number') {
                turn.planStepDurations = { ...(turn.planStepDurations ?? {}), [sid]: dur };
              }
              break;
            }
            case 'tool_use_start':
              turn.steps = turn.steps ?? [];
              turn.steps.push({
                toolUseId: event.toolUseId!,
                name: event.name!,
                status: 'running',
              });
              break;
            case 'tool_use_input_complete': {
              const step = turn.steps?.find((s) => s.toolUseId === event.toolUseId);
              if (step) step.input = event.input;
              break;
            }
            case 'tool_result': {
              const step = turn.steps?.find((s) => s.toolUseId === event.toolUseId);
              if (step) {
                step.output = event.output;
                step.artifacts = event.artifacts;
                step.durationMs = event.durationMs;
                step.status = 'done';
              }
              break;
            }
            case 'tool_error': {
              const step = turn.steps?.find((s) => s.toolUseId === event.toolUseId);
              if (step) {
                step.status = 'error';
                step.error = event.error;
              }
              break;
            }
            case 'browser_frame': {
              // 浏览器自动化实时画面 —— 覆盖为最新一帧(只渲染最新,不堆历史)
              turn.browserFrame = {
                url: event.url ?? '',
                title: event.title ?? '',
                image: event.image ?? '',
                action: event.action ?? '',
              };
              break;
            }
            case 'message_revise': {
              // 内部 critic/grounding 触发"静默重答"：丢弃刚才流式出来的草稿，
              // 显示轻量"校对中"指示；随后修正后的最终答案会重新流式写入 turn.text。
              turn.text = '';
              turn.revising = true;
              break;
            }
            case 'low_grounding': {
              // Fact-check 失败 —— 在该 assistant turn 上挂一个 banner
              const score = typeof event.score === 'number' ? event.score : 0;
              turn.lowGrounding = {
                messageId: event.messageId ?? turn.id,
                score,
                unsupported: Array.isArray(event.unsupported) ? event.unsupported : [],
                retried: !!event.retried,
              };
              break;
            }
            case 'billing_charged': {
              // 后端在每轮扣费后推送一条 SSE: { type:'billing_charged', amount, balance }
              // 乐观更新 —— 直接 setCredits 免去网络往返；如果该事件还没上线 ('done' 兜底会 refetch)
              const bal = (event as any).balance;
              if (typeof bal === 'number') {
                useBalanceStore.getState().setCredits(bal);
              }
              break;
            }
            case 'suggestions':
              turn.suggestions = (event as any).items ?? [];
              break;
            case 'done':
            case 'message_complete':
              turn.revising = false; // 收尾清掉"校对中"指示（兜底）
              if (event.type === 'done') {
                turn.done = true;
                inFlightRef.current = false;
                cancelRef.current = null;
                setBusy(false);
                setThinking('');
                // 关键: 每轮聊天结束都重拉余额 —— 即便后端没推 billing_charged 也保底同步
                useBalanceStore.getState().refetch().catch(() => { /* ignore */ });
                // 智能时机：对话结束后异步检查是否该弹自动记忆 toast
                api.consolidateMemoryShouldSuggest()
                  .then((r) => {
                    if (!r.shouldSuggest) return;
                    return api.consolidateMemoryPreview();
                  })
                  .then((r) => {
                    if (!r) return;
                    const candidates = r.extracted.filter((m) => !m.alreadyExists && m.confidence >= 0.7);
                    if (candidates.length > 0) setMemorySuggestions(candidates);
                  })
                  .catch(() => { /* ignore */ });
              }
              break;
          }
          return next;
        });
        if (event.type === 'done') onConversationFinished?.();
      },
    );
    cancelRef.current = cancel;
  }, [input, pendingAttachments, conversationId, busy, onConversationCreated, onConversationFinished]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  // 停止生成：取消 SSE + 本地收尾(后端 AbortError 分支不再回推事件，所以 UI 自己收尾)。
  const handleStop = useCallback(() => {
    cancelRef.current?.();
    cancelRef.current = null;
    inFlightRef.current = false;
    setBusy(false);
    setThinking('');
    setTurns((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last && last.role === 'assistant' && !last.done) {
        last.done = true;
        last.revising = false;
        last.text = (last.text ? last.text + '\n\n' : '') + '（已停止）';
      }
      return next;
    });
  }, []);

  const empty = turns.length === 0;

  return (
    <div className="flex flex-col h-full relative">
      {memorySuggestions && memorySuggestions.length > 0 && (
        <MemorySuggestionToast
          suggestions={memorySuggestions}
          onSaved={() => setMemorySuggestions(null)}
          onDismiss={() => setMemorySuggestions(null)}
        />
      )}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-8">
        <div className="max-w-3xl mx-auto">
          {empty && <EmptyState onPick={(prompt) => handleSubmit(prompt)} />}
          {turns.map((t) => (
            <TurnBubble
              key={t.id}
              turn={t}
              onSuggestion={(p) => handleSubmit(p)}
              canFork={!!conversationId && t.done === true}
              onFork={async () => {
                if (!conversationId) return;
                if (!(await confirmDialog({ title: '在这条消息上 fork 一个新对话?', body: '会复制到此处为止的所有消息到新对话。', confirmText: 'Fork' }))) return;
                try {
                  const r = await api.forkConversation(conversationId, t.id);
                  // 跳转到新对话
                  if (typeof onConversationCreated === 'function') {
                    onConversationCreated(r.id);
                  } else {
                    location.href = `/chat?c=${r.id}`;
                  }
                } catch (e: any) {
                  toast.error('Fork 失败: ' + friendlyError(e));
                }
              }}
            />
          ))}
          {thinking && (
            <div className="my-4 text-sm text-ink-400 italic font-mono">
              💭 {thinking}<span className="animate-pulse">▌</span>
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-cream-400/60 bg-cream-100">
        <div className="max-w-3xl mx-auto px-6 py-4">
          {pendingAttachments.length > 0 && (
            <div className="mb-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] text-ink-400">已选 {pendingAttachments.length} 个附件</span>
                {pendingAttachments.length > 1 && (
                  <button
                    onClick={() => setPendingAttachments([])}
                    className="text-[11px] text-ink-400 hover:text-claude-orange"
                  >
                    清空
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2 max-h-44 overflow-y-auto pr-1">
                {pendingAttachments.map((a, i) => {
                  const isImg = /^image\//.test(a.mimeType ?? '');
                  return (
                    <div key={i} className="relative">
                      {isImg ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img src={a.cdnUrl} alt="" className="w-16 h-16 object-cover rounded-lg border border-cream-400" />
                      ) : (
                        <div
                          className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg bg-white border border-cream-400 text-xs text-ink-700 max-w-[180px]"
                          title={(a as any).name ?? a.mimeType}
                        >
                          <span aria-hidden>{fileEmoji(a)}</span>
                          <span className="truncate">{(a as any).name ?? '文件'}</span>
                        </div>
                      )}
                      <button
                        onClick={() => setPendingAttachments((arr) => arr.filter((_, j) => j !== i))}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-ink-900 text-cream-50 text-xs rounded-full flex items-center justify-center"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-white border border-cream-400 rounded-2xl p-3 shadow-soft
                          focus-within:border-claude-400 focus-within:shadow-lift
                          transition-all duration-200">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              disabled={busy}
              placeholder={busy ? 'Neptune 正在思考...' : '问 Neptune 任何跨境运营问题，或上传图片 / 文件（PDF、CSV、表格…）'}
              className="w-full px-2 py-1 bg-transparent text-ink-900 placeholder-ink-400 focus:outline-none resize-none"
            />
            <div className="flex items-center justify-between mt-2">
              <CompactUploader onUploaded={(f) => setPendingAttachments((a) => [...a, f])} disabled={busy} />
              <div className="flex items-center gap-3">
                <span className="text-xs text-ink-400 hidden sm:inline">
                  <kbd className="px-1.5 py-0.5 rounded border border-cream-400 bg-cream-100 text-ink-500 text-[10px] font-mono">Enter</kbd> 发送
                  <span className="mx-1.5 text-ink-300">·</span>
                  <kbd className="px-1.5 py-0.5 rounded border border-cream-400 bg-cream-100 text-ink-500 text-[10px] font-mono">⇧Enter</kbd> 换行
                </span>
                {busy ? (
                  <button
                    onClick={handleStop}
                    title="停止生成"
                    className="group inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-medium
                               bg-rose-600 text-cream-50 shadow-soft
                               hover:bg-rose-700 hover:shadow-lift hover:-translate-y-[1px]
                               active:translate-y-0 transition-all duration-150"
                  >
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-cream-50" aria-hidden />
                    停止
                  </button>
                ) : (
                  <button
                    onClick={handleSubmit}
                    disabled={!input.trim() && pendingAttachments.length === 0}
                    className="group inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-sm font-medium
                               bg-ink-900 text-cream-50 shadow-soft
                               hover:bg-ink-800 hover:shadow-lift hover:-translate-y-[1px]
                               active:translate-y-0
                               disabled:bg-ink-300 disabled:shadow-none disabled:hover:translate-y-0 disabled:cursor-not-allowed
                               transition-all duration-150"
                  >
                    发送
                    <span className="text-[10px] opacity-70 group-hover:translate-x-0.5 transition-transform">↵</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  // 时间感知的问候(客户端 mount 后才算,避免 hydration 错位)
  const [greeting, setGreeting] = useState('你好');
  useEffect(() => {
    const h = new Date().getHours();
    setGreeting(h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : h < 22 ? '晚上好' : '夜深了');
  }, []);

  const examples: Array<{ text: string; category: string; icon: React.ReactNode }> = [
    { text: '帮我生成一张白底商品图',                category: '出图',       icon: <CameraIcon /> },
    { text: '我想做一个 yoga mat 的 listing，市场 US', category: 'Listing',    icon: <DocIcon /> },
    { text: '帮我做一个无线耳机品类的选品调研',       category: '选品',       icon: <SearchIcon /> },
    { text: '把这张图换成北欧家居场景',               category: '风格迁移',   icon: <SwapIcon /> },
  ];

  return (
    <div className="py-16 px-6 text-center max-w-2xl mx-auto">
      {/* eyebrow:小标签 */}
      <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-ink-500 mb-5 animate-fade-up">
        <span className="w-1.5 h-1.5 bg-claude-orange rounded-full" />
        Neptune.AI
        <span className="w-1.5 h-1.5 bg-claude-orange rounded-full" />
      </div>

      {/* 时间感知大标题 */}
      <h1 className="font-serif text-5xl md:text-6xl text-ink-900 tracking-tightish leading-none animate-fade-up [animation-delay:80ms]">
        {greeting}<span className="text-claude-orange">.</span>
      </h1>

      {/* 副标题 + 装饰短线 */}
      <div className="mt-6 animate-fade-up [animation-delay:160ms]">
        <div className="w-10 h-px bg-claude-orange/50 mx-auto" />
        <p className="mt-4 text-ink-500">告诉我你想做什么</p>
      </div>

      {/* 建议卡片 —— 带分类 eyebrow + 图标 + hover 抬升 + 底部橙线滑出 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-12 animate-fade-up [animation-delay:280ms]">
        {examples.map((e) => (
          <button
            key={e.text}
            onClick={() => onPick(e.text)}
            className="group relative text-left bg-white border border-cream-400/60 rounded-xl p-4
                       transition-all duration-200 ease-out overflow-hidden
                       hover:border-claude-300 hover:-translate-y-[1px] hover:shadow-lift
                       focus-visible:outline-none focus-visible:shadow-ringClaude"
          >
            <div className="flex items-start gap-3">
              <div className="shrink-0 w-9 h-9 rounded-lg bg-claude-50 text-claude-orange
                              flex items-center justify-center
                              transition-transform duration-200 group-hover:scale-110">
                {e.icon}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[10px] uppercase tracking-[0.16em] text-claude-orange font-medium">
                  {e.category}
                </div>
                <div className="text-sm text-ink-800 mt-1 leading-snug">{e.text}</div>
              </div>
            </div>
            {/* 点击即运行的提示(hover 浮现) */}
            <span className="absolute top-3 right-3 inline-flex items-center gap-1 text-[10px] text-ink-400 opacity-0 group-hover:opacity-100 transition-opacity">
              直接运行 <span className="text-claude-orange">↵</span>
            </span>
            {/* 底部橙线 hover 时由 0 滑到全宽 */}
            <div aria-hidden className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500" />
          </button>
        ))}
      </div>
    </div>
  );
}

// ── 建议卡片图标(单色描线,品牌橙)──
const _ICON: React.SVGProps<SVGSVGElement> = {
  width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none',
  stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
};
function CameraIcon() {
  return (
    <svg {..._ICON} aria-hidden>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <circle cx="12" cy="13" r="3.5" />
      <path d="M9 6 L10 4 L14 4 L15 6" />
    </svg>
  );
}
function DocIcon() {
  return (
    <svg {..._ICON} aria-hidden>
      <path d="M7 3 L7 21 L19 21 L19 7 L15 3 Z" />
      <path d="M15 3 L15 7 L19 7" />
      <line x1="10" y1="13" x2="16" y2="13" />
      <line x1="10" y1="16" x2="14" y2="16" />
    </svg>
  );
}
function SearchIcon() {
  return (
    <svg {..._ICON} aria-hidden>
      <circle cx="11" cy="11" r="6" />
      <line x1="15.5" y1="15.5" x2="20" y2="20" />
    </svg>
  );
}
function SwapIcon() {
  // 两个交叠的图片框 + 切换箭头(风格迁移感)
  return (
    <svg {..._ICON} aria-hidden>
      <rect x="3" y="6" width="11" height="11" rx="1.5" />
      <rect x="10" y="11" width="11" height="11" rx="1.5" />
      <circle cx="7" cy="10" r="1.2" />
    </svg>
  );
}

// ── 上传:accept 列表 / 允许扩展名(与后端 file-types.ts 一致) / 批量上限 ──
const UPLOAD_ACCEPT =
  'image/*,video/mp4,video/quicktime,video/webm,' +
  '.pdf,.csv,.tsv,.txt,.text,.log,.md,.markdown,.json,.ndjson,.jsonl,.xml,.yaml,.yml,.html,.htm,.rtf,' +
  '.xlsx,.docx,.doc,.odt,.pptx,.ppt,.odp,' +
  'application/pdf,text/csv,text/plain,text/markdown,application/json,text/html,' +
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword,' +
  'application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint';

const UPLOAD_ALLOWED_EXT = new Set([
  'jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'svg', 'ico', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif',
  'mp4', 'm4v', 'mov', 'webm',
  'pdf', 'rtf',
  'xlsx',
  'docx', 'doc', 'odt', 'pptx', 'ppt', 'odp',
  'txt', 'text', 'log', 'csv', 'tsv', 'tab', 'md', 'markdown', 'json', 'ndjson', 'jsonl', 'xml', 'yaml', 'yml', 'html', 'htm',
]);

const UP_MAX_FILES = 60; // 一次最多上传份数(覆盖"至少 30 份"的需求)
const UP_PER_FILE_MAX = 50 * 1024 * 1024;
const UP_MAX_TOTAL = 200 * 1024 * 1024;
const UP_CONCURRENCY = 4;

function extLower(name: string): string {
  const m = /\.([a-z0-9]+)\s*$/i.exec((name || '').trim());
  return m ? m[1].toLowerCase() : '';
}

/** 按类型给附件配个小图标。 */
function fileEmoji(a: { mimeType?: string; name?: string }): string {
  const m = (a.mimeType || '').toLowerCase();
  const e = extLower(a.name || '');
  if (/spreadsheet|ms-excel/.test(m) || ['xlsx', 'csv', 'tsv'].includes(e)) return '📊';
  if (/word|msword/.test(m) || ['docx', 'doc', 'odt'].includes(e)) return '📝';
  if (/presentation|powerpoint/.test(m) || ['pptx', 'ppt', 'odp'].includes(e)) return '📑';
  if (m.includes('pdf') || e === 'pdf') return '📕';
  return '📄';
}

/** 有界并发上传。 */
async function runUploadPool(items: File[], conc: number, worker: (f: File) => Promise<void>): Promise<void> {
  let idx = 0;
  const run = async (): Promise<void> => {
    const i = idx++;
    if (i >= items.length) return;
    await worker(items[i]);
    return run();
  };
  await Promise.all(Array.from({ length: Math.min(conc, items.length) }, run));
}

function CompactUploader({ onUploaded, disabled }: { onUploaded: (f: UploadedFile) => void; disabled?: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const busy = batch !== null;

  const handleFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      const all = Array.from(fileList);
      // 客户端预筛:跳过隐藏/系统文件、垃圾目录、不支持类型、超大单文件 —— 文件夹常夹带这些。
      let skipType = 0,
        skipBig = 0,
        skipJunk = 0;
      const usable: File[] = [];
      for (const f of all) {
        const rel = (f as any).webkitRelativePath || f.name;
        if (
          /(^|\/)(node_modules|\.git|\.next|dist|build|__MACOSX|\.DS_Store)(\/|$)/i.test(rel) ||
          /(^|\/)\./.test(rel) ||
          f.name.startsWith('.')
        ) {
          skipJunk++;
          continue;
        }
        if (!UPLOAD_ALLOWED_EXT.has(extLower(f.name))) {
          skipType++;
          continue;
        }
        if (f.size > UP_PER_FILE_MAX) {
          skipBig++;
          continue;
        }
        usable.push(f);
      }
      if (!usable.length) {
        toast.error(`没有可上传的文件（跳过 ${skipType} 不支持 / ${skipBig} 超大 / ${skipJunk} 隐藏·系统）`);
        return;
      }
      // 数量上限 + 总体积上限
      let capCount = 0,
        capSize = 0;
      let picked = usable;
      if (picked.length > UP_MAX_FILES) {
        capCount = picked.length - UP_MAX_FILES;
        picked = picked.slice(0, UP_MAX_FILES);
      }
      const final: File[] = [];
      let total = 0;
      for (const f of picked) {
        if (total + f.size > UP_MAX_TOTAL) {
          capSize++;
          continue;
        }
        total += f.size;
        final.push(f);
      }

      setBatch({ done: 0, total: final.length });
      let ok = 0,
        fail = 0;
      const { uploadFile } = await import('@/lib/api');
      await runUploadPool(final, UP_CONCURRENCY, async (f) => {
        try {
          const r = await uploadFile(f);
          onUploaded({ ...r, name: f.name });
          ok++;
        } catch {
          fail++;
        } finally {
          setBatch((b) => (b ? { done: b.done + 1, total: b.total } : null));
        }
      });
      setBatch(null);

      const notes: string[] = [];
      if (skipType) notes.push(`${skipType} 不支持`);
      if (skipBig) notes.push(`${skipBig} 超大`);
      if (skipJunk) notes.push(`${skipJunk} 隐藏·系统`);
      if (capCount) notes.push(`${capCount} 超 ${UP_MAX_FILES} 份上限`);
      if (capSize) notes.push(`${capSize} 超总体积`);
      if (fail) notes.push(`${fail} 失败`);
      const msg = `已上传 ${ok} 个文件${notes.length ? `（跳过 ${notes.join('、')}）` : ''}`;
      if (ok > 0) toast.success(msg);
      else toast.error(msg);
    },
    [onUploaded],
  );

  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={disabled || busy}
        className="px-2.5 py-1.5 text-xs text-ink-600 hover:text-ink-900 hover:bg-cream-200 rounded-md disabled:opacity-50"
      >
        📎 上传文件
      </button>
      <button
        type="button"
        onClick={() => folderRef.current?.click()}
        disabled={disabled || busy}
        title="上传整个文件夹(自动跳过隐藏/系统文件，最多 60 份)"
        className="px-2.5 py-1.5 text-xs text-ink-600 hover:text-ink-900 hover:bg-cream-200 rounded-md disabled:opacity-50"
      >
        📁 文件夹
      </button>
      {busy && <span className="text-[11px] text-ink-400 tabular-nums">上传中 {batch!.done}/{batch!.total}…</span>}
      <input
        ref={fileRef}
        type="file"
        multiple
        accept={UPLOAD_ACCEPT}
        className="hidden"
        onChange={async (e) => {
          await handleFiles(e.target.files);
          if (fileRef.current) fileRef.current.value = '';
        }}
      />
      <input
        ref={folderRef}
        type="file"
        {...({ webkitdirectory: '', directory: '', mozdirectory: '' } as any)}
        className="hidden"
        onChange={async (e) => {
          await handleFiles(e.target.files);
          if (folderRef.current) folderRef.current.value = '';
        }}
      />
    </div>
  );
}

function TurnBubble({ turn, canFork, onFork, onSuggestion }: { turn: Turn; canFork?: boolean; onFork?: () => void; onSuggestion?: (prompt: string) => void }) {
  if (turn.role === 'user') {
    return (
      <div className="my-6 flex justify-end group">
        <div className="max-w-[80%] bg-white border border-cream-400 rounded-2xl rounded-tr-md px-5 py-3 relative">
          {turn.attachments && turn.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {turn.attachments.map((a, i) => {
                const mt = a.mimeType ?? '';
                if (/^image\//.test(mt)) {
                  /* eslint-disable-next-line @next/next/no-img-element */
                  return <img key={i} src={a.cdnUrl} alt="" className="w-24 h-24 object-cover rounded-lg" />;
                }
                if (/^video\//.test(mt)) {
                  return <VideoPlayer key={i} src={a.cdnUrl} className="w-40 aspect-square object-cover rounded-lg" />;
                }
                return (
                  <a
                    key={i}
                    href={a.cdnUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-cream-100 border border-cream-400 text-xs text-ink-700 hover:text-claude-orange hover:border-claude-orange max-w-[220px] transition-colors"
                    title={(a as any).name ?? mt}
                  >
                    <span aria-hidden>📄</span>
                    <span className="truncate">{(a as any).name ?? mt ?? '文件'}</span>
                  </a>
                );
              })}
            </div>
          )}
          <div className="whitespace-pre-wrap text-ink-900 text-[15px] leading-relaxed">{turn.text}</div>
          {canFork && (
            <button
              onClick={onFork}
              title="从这里 fork 一个新对话试另一个方向"
              className="absolute -bottom-2 -left-2 opacity-0 group-hover:opacity-100 transition-opacity bg-white border border-cream-400 rounded-full px-2 py-0.5 text-[11px] text-ink-600 hover:text-claude-orange hover:border-claude-orange shadow-soft"
            >
              ⑂ fork from here
            </button>
          )}
        </div>
      </div>
    );
  }
  const hasParallel = turn.plan && turn.plan.length > 1 && turn.plan.some((s) => s.dependsOn?.length);
  return (
    <div className="my-6 flex justify-start group">
      <div className="max-w-[90%] space-y-3 relative">
        {turn.plan && turn.plan.length > 1 && <PlanDAG plan={turn.plan} steps={turn.steps ?? []} stepStatus={turn.planStepStatus} stepDurations={turn.planStepDurations} />}
        {hasParallel ? (
          <ParallelStepGrid steps={turn.steps ?? []} plan={turn.plan!} />
        ) : (
          turn.steps?.map((s) => <ToolStepCard key={s.toolUseId} step={s} />)
        )}
        {turn.browserFrame && <BrowserLiveView frame={turn.browserFrame} live={!turn.done} />}
        {turn.revising && !turn.text && (
          <div className="inline-flex items-center gap-1.5 text-xs text-ink-500 mt-1">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-ink-400 animate-pulse" />
            正在校对…
          </div>
        )}
        {turn.text && (
          <MarkdownContent text={turn.text} streaming={!turn.done} />
        )}
        {turn.lowGrounding && (
          <LowGroundingBanner info={turn.lowGrounding} />
        )}
        {/* Agentic 闭环：下一步建议 chip —— 点一下就作为下一条消息发出,把任务往前推进 */}
        {turn.done && turn.suggestions && turn.suggestions.length > 0 && onSuggestion && (
          <div className="flex flex-wrap gap-2 pt-1">
            <span className="inline-flex items-center text-[11px] text-ink-400 pr-0.5">下一步</span>
            {turn.suggestions.map((s, i) => (
              <button
                key={i}
                onClick={() => onSuggestion(s.prompt)}
                title={s.prompt}
                className="group/sg inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-ink-700 bg-white border border-cream-400 hover:border-claude-orange hover:text-claude-700 hover:bg-claude-50 hover:-translate-y-[1px] shadow-soft transition-all duration-150"
              >
                <span className="text-claude-orange">✦</span>
                {s.label}
                <span className="text-ink-300 group-hover/sg:text-claude-orange transition-colors">→</span>
              </button>
            ))}
          </div>
        )}
        {turn.done && (shouldShowExporter(turn.text) || canFork) && (
          <div className="relative flex justify-end items-center gap-1.5 pt-1">
            {canFork && (
              <button
                type="button"
                onClick={onFork}
                title="从这里 fork 一个新对话试另一个方向"
                className="bg-white border border-cream-400 rounded-full px-2 py-0.5 text-[11px] text-ink-600 hover:text-claude-orange hover:border-claude-orange shadow-soft"
              >
                ⑂ fork from here
              </button>
            )}
            {shouldShowExporter(turn.text) && <ReportExporter text={turn.text} />}
          </div>
        )}
      </div>
    </div>
  );
}

function PlanDAG({
  plan,
  steps,
  stepStatus,
  stepDurations,
}: {
  plan: Array<{ id: string; tool: string; dependsOn?: string[]; intent?: string }>;
  steps: AgentStep[];
  stepStatus?: Record<string, 'pending' | 'running' | 'done' | 'skipped' | 'failed'>;
  stepDurations?: Record<string, number>;
}) {
  // 计算 layers (拓扑层)
  const layers: typeof plan[] = [];
  const placed = new Set<string>();
  while (placed.size < plan.length) {
    const layer = plan.filter((s) => !placed.has(s.id) && (s.dependsOn ?? []).every((d) => placed.has(d)));
    if (layer.length === 0) break;
    layers.push(layer);
    layer.forEach((s) => placed.add(s.id));
  }
  // Fallback: 老消息没有 stepStatus → 用旧 tool-name 匹配
  const stepByToolFirstFree = (tool: string, used: Set<string>) => {
    const found = steps.find((s) => s.name === tool && !used.has(s.toolUseId));
    if (found) used.add(found.toolUseId);
    return found;
  };
  const used = new Set<string>();
  const totalDone = stepStatus ? Object.values(stepStatus).filter((s) => s === 'done').length : 0;
  // 总耗时: 取每个 layer 内 step 的最大耗时之和（DAG 关键路径下限近似 —— 并行的同层只算最慢）
  let criticalPathMs = 0;
  if (stepDurations) {
    for (const layer of layers) {
      let layerMax = 0;
      for (const s of layer) {
        const d = stepDurations[s.id];
        if (typeof d === 'number' && d > layerMax) layerMax = d;
      }
      criticalPathMs += layerMax;
    }
  }
  const totalSumMs = stepDurations ? Object.values(stepDurations).reduce((s, d) => s + d, 0) : 0;
  const savedByParallelMs = totalSumMs - criticalPathMs;
  return (
    <div className="border border-cream-400 bg-cream-50/60 rounded-xl p-4">
      <div className="text-[11px] uppercase tracking-wider text-ink-400 mb-3 font-medium flex items-center justify-between">
        <span>规划 · DAG ({plan.length} 步)</span>
        <div className="flex items-center gap-3 normal-case">
          {stepStatus && <span className="text-ink-500">{totalDone}/{plan.length} 完成</span>}
          {criticalPathMs > 0 && (
            <span className="text-ink-500" title={`串行总耗时 ${(totalSumMs / 1000).toFixed(1)}s · 并行节省 ${(savedByParallelMs / 1000).toFixed(1)}s`}>
              ⏱ {(criticalPathMs / 1000).toFixed(1)}s
              {savedByParallelMs > 100 && (
                <span className="ml-1 text-emerald-700">−{(savedByParallelMs / 1000).toFixed(1)}s</span>
              )}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {layers.map((layer, li) => (
          <div key={li} className="flex items-center gap-2">
            <div className="flex flex-col gap-1.5">
              {layer.map((s) => {
                const explicit = stepStatus?.[s.id];
                const fallbackStep = !explicit ? stepByToolFirstFree(s.tool, used) : undefined;
                const status: string = explicit ?? (fallbackStep ? fallbackStep.status : 'pending');
                const label = TOOL_LABEL[s.tool] ?? s.tool;
                const color =
                  status === 'done' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : status === 'failed' || status === 'error' ? 'bg-red-50 text-red-700 border-red-200'
                  : status === 'skipped' ? 'bg-cream-100 text-ink-400 border-cream-300 line-through'
                  : status === 'running' ? 'bg-claude-50 text-claude-700 border-claude-200 animate-pulse ring-2 ring-claude-200'
                  : 'bg-cream-200 text-ink-500 border-cream-300';
                const icon =
                  status === 'done' ? '✓'
                  : status === 'failed' || status === 'error' ? '✗'
                  : status === 'skipped' ? '⊘'
                  : status === 'running' ? '◐'
                  : '○';
                const dur = stepDurations?.[s.id];
                return (
                  <div
                    key={s.id}
                    className={`text-xs px-3 py-1.5 rounded-md border whitespace-nowrap ${color}`}
                    title={s.intent ?? s.tool}
                  >
                    <span className="mr-1.5 opacity-70">{icon}</span>{label}
                    {typeof dur === 'number' && (
                      <span className="ml-1.5 text-[10px] opacity-60 font-mono">{dur < 1000 ? `${dur}ms` : `${(dur / 1000).toFixed(1)}s`}</span>
                    )}
                  </div>
                );
              })}
            </div>
            {li < layers.length - 1 && <div className="text-ink-300">→</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function ParallelStepGrid({ steps, plan }: { steps: AgentStep[]; plan: Array<{ id: string; tool: string; dependsOn?: string[] }> }) {
  // 按 layer 分组渲染（并行的同行展示）
  const layers: typeof plan[] = [];
  const placed = new Set<string>();
  while (placed.size < plan.length) {
    const layer = plan.filter((s) => !placed.has(s.id) && (s.dependsOn ?? []).every((d) => placed.has(d)));
    if (layer.length === 0) break;
    layers.push(layer);
    layer.forEach((s) => placed.add(s.id));
  }
  const stepsByToolQueue: Record<string, AgentStep[]> = {};
  for (const s of steps) (stepsByToolQueue[s.name] = stepsByToolQueue[s.name] ?? []).push(s);
  const used = new Set<string>();
  const popStep = (tool: string) => {
    const q = stepsByToolQueue[tool] ?? [];
    const next = q.find((s) => !used.has(s.toolUseId));
    if (next) used.add(next.toolUseId);
    return next;
  };
  return (
    <>
      {layers.map((layer, li) => (
        <div key={li} className={layer.length > 1 ? 'grid grid-cols-2 gap-3' : 'space-y-3'}>
          {layer.map((s) => {
            const step = popStep(s.tool);
            return step ? <ToolStepCard key={step.toolUseId} step={step} /> : null;
          })}
        </div>
      ))}
    </>
  );
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 1) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 浏览器自动化"实时画面"面板 —— 假浏览器顶栏(URL + 当前动作)+ 最新一帧截图 */
function BrowserLiveView({ frame, live }: { frame: { url: string; title: string; image: string; action: string }; live: boolean }) {
  const ACTION_LABEL: Record<string, string> = {
    navigate: '正在打开网页', click: '正在点击', type: '正在输入', snapshot: '读取页面', screenshot: '截图',
  };
  return (
    <div className="rounded-xl border border-cream-400 bg-cream-50 overflow-hidden shadow-soft max-w-xl">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-cream-300 bg-white/70">
        <span className="flex gap-1 flex-shrink-0" aria-hidden>
          <span className="w-2.5 h-2.5 rounded-full bg-red-400/70" />
          <span className="w-2.5 h-2.5 rounded-full bg-amber-400/70" />
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400/70" />
        </span>
        <span className="text-[11px] text-ink-500 font-mono truncate flex-1" title={frame.url}>{frame.url || '加载中…'}</span>
        {live && (
          <span className="text-[10px] text-claude-orange inline-flex items-center gap-1 flex-shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-claude-orange animate-pulse" />
            {ACTION_LABEL[frame.action] ?? frame.action}…
          </span>
        )}
      </div>
      {frame.image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={frame.image} alt="浏览器实时画面" className="w-full block bg-white" />
      )}
    </div>
  );
}

function ToolStepCard({ step }: { step: AgentStep }) {
  const label = TOOL_LABEL[step.name] ?? step.name;
  const color =
    step.status === 'error' ? 'bg-claude-50 border-claude-200'
    : step.status === 'done' ? 'bg-white border-cream-400'
    : 'bg-cream-50 border-cream-400';
  const dur = formatDuration(step.durationMs);
  return (
    <div className={`border rounded-xl p-4 ${color}`}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 text-sm">
          <span className={`w-1.5 h-1.5 rounded-full ${
            step.status === 'done' ? 'bg-emerald-500'
            : step.status === 'error' ? 'bg-claude-600'
            : 'bg-claude-400 animate-pulse'
          }`}></span>
          <span className="font-medium text-ink-800">调用工具：{label}</span>
          {/* Provenance badge — reads tool_result envelope when Stream B has wrapped it.
              Silent no-op for legacy raw outputs so it never breaks the trace. */}
          <InlineProvenanceBadgeFromPayload payload={step.output} />
          {dur && <span className="text-ink-400 text-xs">· {dur}</span>}
        </div>
        <span className="text-[10px] uppercase tracking-wider text-ink-400 font-mono">{step.name}</span>
      </div>

      {step.input && (
        <details className="text-xs text-ink-500 mb-3">
          <summary className="cursor-pointer hover:text-ink-700 select-none">输入参数</summary>
          <pre className="mt-1.5 p-2 bg-cream-100 rounded font-mono text-[11px] overflow-x-auto">
            {JSON.stringify(step.input, null, 2)}
          </pre>
        </details>
      )}

      {step.error && <div className="text-claude-700 text-sm">✗ {step.error}</div>}

      {step.artifacts && step.artifacts.map((a, i) => <ArtifactRenderer key={i} artifact={a} />)}
    </div>
  );
}

/** 从资产 URL 末段取原始文件名(带扩展名)；取不到则用 neptune-<id>.<ext> 兜底。 */
function filenameFromUrl(url: string, id: string | undefined, ext: string): string {
  try {
    const last = new URL(url).pathname.split('/').pop() || '';
    if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return decodeURIComponent(last);
  } catch {
    /* ignore */
  }
  return `neptune-${(id || 'asset').slice(0, 8)}.${ext}`;
}

/** 下载资产：fetch 成 blob 触发真实下载(资产已配 CORS)；异常则兜底新标签打开供右键另存。 */
async function downloadAsset(url: string, filename: string): Promise<void> {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const obj = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = obj;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(obj), 1000);
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

const DOWNLOAD_BTN_CLASS =
  'mt-1 w-40 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md text-xs text-ink-600 bg-cream-100 border border-cream-300 hover:bg-cream-200 hover:text-ink-900 transition-colors';
const DownloadIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

function ArtifactRenderer({ artifact }: { artifact: Artifact }) {
  if (artifact.kind === 'image') {
    const fname = filenameFromUrl(artifact.url, artifact.id, 'png');
    return (
      <div className="inline-block align-top mr-2 mb-2">
        <a href={artifact.url} target="_blank" rel="noreferrer" title="点击查看大图" className="block w-40 aspect-square rounded-lg overflow-hidden bg-cream-200 border border-cream-400 hover:border-claude-400">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={artifact.url} alt="" className="w-full h-full object-cover" />
        </a>
        <button type="button" onClick={() => downloadAsset(artifact.url, fname)} className={DOWNLOAD_BTN_CLASS}>
          <DownloadIcon /> 下载
        </button>
      </div>
    );
  }
  if (artifact.kind === 'video') {
    return (
      <div className="inline-block align-top mr-2 mb-2">
        <VideoPlayer src={artifact.url} className="w-40 aspect-square rounded-lg" />
        <button type="button" onClick={() => downloadAsset(artifact.url, filenameFromUrl(artifact.url, artifact.id, 'mp4'))} className={DOWNLOAD_BTN_CLASS}>
          <DownloadIcon /> 下载
        </button>
      </div>
    );
  }
  if (artifact.kind === 'text') {
    return <div className="text-sm text-ink-700 whitespace-pre-wrap mt-2">{artifact.text}</div>;
  }
  if (artifact.kind === 'json') {
    return (
      <pre className="text-xs font-mono bg-cream-100 rounded p-3 whitespace-pre-wrap text-ink-700 mt-2 overflow-x-auto">
        {artifact.text}
      </pre>
    );
  }
  if (artifact.kind === 'product_candidates') {
    return <ProductCandidatesTable data={artifact.data} />;
  }
  if (artifact.kind === 'listing_draft') {
    return <ListingDraftCard data={artifact.data} />;
  }
  if (artifact.kind === 'subagent_result') {
    return <SubagentResultCard data={artifact.data} />;
  }
  return null;
}

function SubagentResultCard({ data }: { data: SubagentResultData }) {
  return (
    <div className="mt-2 border-l-2 border-claude-400 bg-cream-50 rounded-r-lg p-4">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 text-claude-700 font-medium">
            <span className="text-[10px]">⬡</span> 子助手
          </span>
          <span className="text-ink-700 font-medium">{data.kindLabel}</span>
        </div>
        <div className="text-[10px] text-ink-400">
          {data.model} · {data.toolCallCount} 工具调用 · {(data.durationMs / 1000).toFixed(1)}s
        </div>
      </div>
      <div className="text-[11px] text-ink-400 mb-2 italic">
        指令：{data.task.length > 80 ? data.task.slice(0, 80) + '…' : data.task}
      </div>
      <div className="text-sm text-ink-800 whitespace-pre-wrap leading-relaxed">{data.result}</div>
    </div>
  );
}

function ProductCandidatesTable({ data }: { data: ProductCandidatesData }) {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? data.candidates : data.candidates.slice(0, 5);
  // product_research tool synthesizes ASIN/BSR/reviewCount via Math.random when
  // SP-API isn't bound. Try to surface upstream provenance; if absent, show a
  // conservative "synthetic" warning anyway because this tool is on the
  // high-leak list (audit).
  const provenance = extractProvenance(data) ?? {
    source: 'synthetic' as const,
    note: '当前未接入 Amazon SP-API，ASIN/BSR/价格 由本地合成',
  };
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 mb-3 text-sm">
        <span className="text-ink-500">关键词</span>
        <span className="font-medium text-ink-900">{data.keyword}</span>
        <span className="text-ink-300">·</span>
        <span className="text-ink-500">市场</span>
        <span className="font-medium text-ink-900">{data.marketplace}</span>
        <DataProvenanceBadge provenance={provenance} size="sm" className="ml-2" />
      </div>

      <div className="grid grid-cols-4 gap-2 mb-3">
        <Stat label="候选数" value={data.stats.count.toString()} />
        <Stat label="均价" value={`$${((data.stats.priceRange[0] + data.stats.priceRange[1]) / 2).toFixed(0)}`} />
        <Stat label="平均评分" value={data.stats.avgRating.toString()} />
        <Stat label="月销总和" value={data.stats.totalSales.toLocaleString()} />
      </div>

      <div className="overflow-x-auto -mx-1">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-ink-400 border-b border-cream-300">
              <th className="text-left py-2 px-2 font-normal">ASIN</th>
              <th className="text-left py-2 px-2 font-normal">标题</th>
              <th className="text-right py-2 px-2 font-normal">BSR</th>
              <th className="text-right py-2 px-2 font-normal">评分</th>
              <th className="text-right py-2 px-2 font-normal">价格</th>
              <th className="text-right py-2 px-2 font-normal">月销</th>
              <th className="text-right py-2 px-2 font-normal">机会</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.asin} className="border-b border-cream-200 hover:bg-cream-50">
                <td className="py-2 px-2 font-mono text-[11px] text-ink-600">{c.asin}</td>
                <td className="py-2 px-2 text-ink-800">{c.title}</td>
                <td className="py-2 px-2 text-right text-ink-600">{c.bsr.toLocaleString()}</td>
                <td className="py-2 px-2 text-right text-ink-600">{c.rating}★</td>
                <td className="py-2 px-2 text-right text-ink-600">${c.price_usd}</td>
                <td className="py-2 px-2 text-right text-ink-600">{c.monthly_sales_est.toLocaleString()}</td>
                <td className="py-2 px-2 text-right">
                  <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-medium ${
                    c.opportunity_score >= 0.8 ? 'bg-emerald-100 text-emerald-700'
                    : c.opportunity_score >= 0.6 ? 'bg-amber-100 text-amber-700'
                    : 'bg-cream-300 text-ink-600'
                  }`}>
                    {c.opportunity_score.toFixed(2)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data.candidates.length > 5 && (
        <button
          onClick={() => setShowAll((s) => !s)}
          className="mt-2 text-xs text-claude-600 hover:text-claude-700"
        >
          {showAll ? '收起' : `展开剩余 ${data.candidates.length - 5} 条 →`}
        </button>
      )}
    </div>
  );
}

function ListingDraftCard({ data }: { data: ListingDraftData }) {
  const titleOver = data.charCount.title > data.charCount.titleLimit;
  return (
    <div className="mt-2 space-y-4">
      <div className="text-xs text-ink-400 flex items-center gap-2">
        <span>市场</span>
        <span className="text-ink-700 font-medium">{data.marketplace}</span>
      </div>

      <Section title="标题" charCount={`${data.charCount.title} / ${data.charCount.titleLimit}`} over={titleOver}>
        <div className="text-sm text-ink-800 leading-relaxed">{data.title}</div>
      </Section>

      <Section title="Bullet Points">
        <ul className="space-y-1.5">
          {data.bullets.map((b, i) => (
            <li key={i} className="text-sm text-ink-800 leading-relaxed">{b}</li>
          ))}
        </ul>
      </Section>

      <Section title="Description" charCount={`${data.charCount.description} / ${data.charCount.descLimit}`}>
        <div className="text-sm text-ink-700 leading-relaxed">{data.description}</div>
      </Section>

      <Section title="Search Terms">
        <code className="text-xs text-ink-600 bg-cream-100 px-2 py-1 rounded">{data.searchTerms}</code>
      </Section>
    </div>
  );
}

function Section({ title, charCount, over, children }: { title: string; charCount?: string; over?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <div className="text-[11px] uppercase tracking-wider text-ink-400 font-medium">{title}</div>
        {charCount && (
          <div className={`text-[11px] ${over ? 'text-claude-600' : 'text-ink-400'}`}>{charCount}</div>
        )}
      </div>
      {children}
    </div>
  );
}

const MEMORY_THRESHOLD_KEY = 'neptune.memory.threshold';

function MemorySuggestionToast({
  suggestions: initialSuggestions,
  onSaved,
  onDismiss,
}: {
  suggestions: Array<{ key: string; value: string; category: string; confidence: number; alreadyExists: boolean }>;
  onSaved: () => void;
  onDismiss: () => void;
}) {
  // 用户拒绝某项后立即从本地列表移除（同时调 API 加入持久黑名单）
  const [suggestions, setSuggestions] = useState(initialSuggestions);
  // 阈值滑块 —— 持久化用户偏好到 localStorage（0.5..1.0），默认 0.7
  const [threshold, setThreshold] = useState<number>(() => {
    if (typeof window === 'undefined') return 0.7;
    const v = parseFloat(localStorage.getItem(MEMORY_THRESHOLD_KEY) ?? '');
    return isFinite(v) && v >= 0.5 && v <= 1 ? v : 0.7;
  });
  // 用户手动覆盖的勾选状态：null 表示跟随阈值；Set<idx> 表示用户改过
  const [manualPick, setManualPick] = useState<Set<number> | null>(null);

  // 阈值过滤后实际可选的 —— 用户低于阈值的不会出现在列表里
  const visible = suggestions.filter((m) => m.confidence >= threshold);
  const visibleIdx = suggestions
    .map((m, i) => (m.confidence >= threshold ? i : -1))
    .filter((i) => i >= 0);

  // 当前勾选: 没手动改 = 全部 visible；改过 = 用户的 set 与 visible 交集
  const picked = manualPick
    ? new Set(Array.from(manualPick).filter((i) => visibleIdx.includes(i)))
    : new Set(visibleIdx);

  const [busy, setBusy] = useState(false);

  const togglePick = (idx: number) => {
    const next = new Set(picked);
    next.has(idx) ? next.delete(idx) : next.add(idx);
    setManualPick(next);
  };

  const updateThreshold = (v: number) => {
    setThreshold(v);
    setManualPick(null); // 改阈值时重置手动选
    if (typeof window !== 'undefined') localStorage.setItem(MEMORY_THRESHOLD_KEY, String(v));
  };

  const apply = async () => {
    setBusy(true);
    try {
      const picks = Array.from(picked).map((i) => suggestions[i]);
      await api.consolidateMemoryApply(picks);
      onSaved();
    } catch {
      setBusy(false);
    }
  };

  return (
    <div className="absolute top-3 right-3 z-30 w-96 bg-white border border-claude-300 rounded-xl shadow-soft p-4 animate-in slide-in-from-top-2 duration-300">
      <div className="flex items-start justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="text-lg">🪄</span>
          <span className="font-medium text-sm text-ink-900">想自动记住这些?</span>
        </div>
        <button onClick={onDismiss} className="text-ink-400 hover:text-ink-900 text-sm">✕</button>
      </div>
      <p className="text-xs text-ink-500 mb-2">从最近对话里提取的信息，下次对话自动注入</p>

      {/* 阈值滑块 */}
      <div className="mb-3 p-2 bg-cream-50 rounded-lg">
        <div className="flex items-center justify-between text-[11px] text-ink-500 mb-1">
          <span>仅显示 ≥ <span className="font-mono text-ink-700">{(threshold * 100).toFixed(0)}%</span> 的候选</span>
          <span>{visible.length}/{suggestions.length} 条</span>
        </div>
        <input
          type="range"
          min={0.5}
          max={1}
          step={0.05}
          value={threshold}
          onChange={(e) => updateThreshold(parseFloat(e.target.value))}
          className="w-full accent-claude-orange"
        />
      </div>

      <div className="space-y-1.5 mb-3 max-h-60 overflow-y-auto">
        {visible.length === 0 ? (
          <div className="text-xs text-ink-400 text-center py-4">没有达到当前阈值的候选 — 把滑块拉低试试</div>
        ) : (
          visible.map((m) => {
            const idx = suggestions.indexOf(m);
            const isPicked = picked.has(idx);
            const conf = (m.confidence * 100).toFixed(0);
            const banKey = async (e: React.MouseEvent) => {
              e.preventDefault();
              e.stopPropagation();
              // 乐观更新：从本地立刻移除 + 后端加黑名单
              setSuggestions((s) => s.filter((x) => x.key !== m.key));
              try {
                await api.addMemoryBlacklist(m.key, 'user_rejected_in_toast');
              } catch { /* ignore */ }
            };
            return (
              <label
                key={idx}
                className={`flex items-center gap-2 px-2 py-1.5 rounded border text-xs cursor-pointer transition group ${
                  isPicked ? 'bg-cream-50 border-claude-300' : 'bg-white border-cream-300'
                }`}
              >
                <input
                  type="checkbox"
                  checked={isPicked}
                  onChange={() => togglePick(idx)}
                  className="accent-claude-orange"
                />
                <code className="font-mono text-ink-800">{m.key}</code>
                <span className="text-ink-400">=</span>
                <span className="flex-1 truncate text-ink-700">{m.value}</span>
                <span className={`${m.confidence >= 0.85 ? 'text-emerald-700' : 'text-amber-700'}`}>{conf}%</span>
                <button
                  onClick={banKey}
                  title="拒绝这个 key — 以后不再提示"
                  className="opacity-0 group-hover:opacity-100 text-ink-400 hover:text-red-600 px-1"
                >
                  ⊘
                </button>
              </label>
            );
          })
        )}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button onClick={onDismiss} className="text-xs text-ink-500 hover:text-ink-900 px-2 py-1">
          稍后
        </button>
        <button
          onClick={apply}
          disabled={busy || picked.size === 0}
          className="text-xs bg-claude-orange hover:bg-claude-orange/90 text-white px-3 py-1.5 rounded disabled:opacity-50"
        >
          保存 {picked.size}
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-cream-100 border border-cream-300 rounded-lg px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-ink-400">{label}</div>
      <div className="font-serif text-lg text-ink-900 mt-0.5">{value}</div>
    </div>
  );
}
