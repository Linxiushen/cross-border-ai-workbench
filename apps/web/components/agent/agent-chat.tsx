'use client';

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Bot,
  Camera,
  FileText,
  FolderOpen,
  LoaderCircle,
  Paperclip,
  Search as SearchIcon,
  Sparkles,
  Square,
  WandSparkles,
  Wrench,
  X,
} from 'lucide-react';
import { api, getToken, request, streamAgentConverse } from '@/lib/api';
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
import { GatewaySelector, type GatewaySelection } from './gateway-selector';
import { AgentCapabilitySelector } from './agent-capability-selector';
import type { AgentCapabilitySelection } from '@/lib/agent-capabilities-api';
import { ToolApprovalCard } from './tool-approval-card';
import { agentApprovalsApi } from '@/lib/agent-approvals-api';
import { decodeContextWindowEvent, type ContextWindowStatus } from '@/lib/agent-context-status';
import { ContextWindowNotice } from './context-window-status';
import {
  chatDraftKey,
  clearChatDraft,
  getChatDraftStorage,
  isNearChatBottom,
  readChatDraft,
  shouldSubmitChatKey,
  writeChatDraft,
} from '@/lib/chat-interaction';
import { decodeFlagIdentity } from '@/lib/flag-session';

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
  mode?: 'append';
  approvalId?: string;
  toolName?: string;
  reason?: string;
  expiresAt?: string;
  connectionName?: string;
  modelId?: string;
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
  balanceAfter?: number;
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
  error?: string;
  modelLabel?: string;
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

interface ChatApproval {
  approvalId: string;
  toolUseId: string;
  toolName: string;
  input: unknown;
  expiresAt?: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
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
  taskId?: string;
  initialPrompt?: string;
  onRunSettled?: () => void;
  onConversationCreated?: (id: string) => void;
  onConversationFinished?: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export function AgentChat({ conversationId: initialId, taskId, initialPrompt, onRunSettled, onConversationCreated, onConversationFinished, onBusyChange }: AgentChatProps = {}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [approvals, setApprovals] = useState<ChatApproval[]>([]);
  const [input, setInput] = useState(initialPrompt ?? '');
  const [pendingAttachments, setPendingAttachments] = useState<UploadedFile[]>([]);
  const [draftReady, setDraftReady] = useState(false);
  const [enterSends, setEnterSends] = useState(true);
  const [followingOutput, setFollowingOutput] = useState(true);
  const [thinking, setThinking] = useState('');
  const [contextWindow, setContextWindow] = useState<ContextWindowStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [gatewaySelection, setGatewaySelection] = useState<GatewaySelection>({});
  const [capabilitySelection, setCapabilitySelection] = useState<AgentCapabilitySelection>({ profileId: 'general', skillKeys: [] });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const profileId = params.get('profile');
    const skillKeys = params.getAll('skill').filter((key) => /^[a-zA-Z0-9_-]{1,80}$/.test(key)).slice(0, 4);
    if (profileId || skillKeys.length) setCapabilitySelection({ profileId: profileId || 'general', skillKeys });
  }, []);
  const [conversationId, setConversationId] = useState<string | undefined>(initialId);
  const [draftIdentity] = useState(() => {
    try { return decodeFlagIdentity(getToken()); } catch { return null; }
  });
  const initialDraftKeyRef = useRef(chatDraftKey(draftIdentity, initialId, taskId));
  const activeDraftKey = chatDraftKey(draftIdentity, conversationId, taskId);
  const lastDraftKeyRef = useRef(activeDraftKey);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [memorySuggestions, setMemorySuggestions] = useState<
    Array<{ key: string; value: string; category: string; confidence: number; alreadyExists: boolean }> | null
  >(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const streamCancelsRef = useRef(new Map<string, () => void>());
  const activeRunRef = useRef<string | null>(null);
  const activeAssistantTurnIdRef = useRef<string | null>(null);
  const historySeqRef = useRef(0);
  const aliveRef = useRef(true);
  const inFlightRef = useRef(false); // 同步在途守卫：挡住同一 tick 的双触发(busy state 是异步的，挡不住)
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const followOutputRef = useRef(true);

  useEffect(() => {
    const storage = getChatDraftStorage(window);
    if (initialPrompt === undefined) {
      const restored = readChatDraft(storage, initialDraftKeyRef.current);
      setInput(restored.text);
      setPendingAttachments(restored.attachments);
    }
    setDraftReady(true);
  }, [initialPrompt]);

  useEffect(() => {
    if (!draftReady) return;
    const storage = getChatDraftStorage(window);
    if (lastDraftKeyRef.current !== activeDraftKey) {
      clearChatDraft(storage, lastDraftKeyRef.current);
      lastDraftKeyRef.current = activeDraftKey;
    }
    writeChatDraft(storage, activeDraftKey, { text: input, attachments: pendingAttachments });
  }, [activeDraftKey, draftReady, input, pendingAttachments]);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const sync = () => setEnterSends(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
      textarea.style.overflowY = textarea.scrollHeight > 160 ? 'auto' : 'hidden';
    });
    return () => cancelAnimationFrame(frame);
  }, [input]);

  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  useEffect(() => {
    const controller = new AbortController();
    setApprovals([]);
    if (initialId) {
      agentApprovalsApi.pending(initialId, controller.signal).then((rows) => {
        if (!controller.signal.aborted) setApprovals((current) => {
          const ids = new Set(current.map((item) => item.approvalId));
          return [...current, ...rows.filter((row) => !ids.has(row.id)).map((row) => ({ approvalId: row.id, toolUseId: row.toolUseId, toolName: row.toolName, input: row.input, expiresAt: row.expiresAt, status: 'pending' as const }))];
        });
      }).catch(() => { /* History can still be read if the approval list is unavailable. */ });
    }
    return () => controller.abort();
  }, [initialId]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      activeRunRef.current = null;
      activeAssistantTurnIdRef.current = null;
      inFlightRef.current = false;
      for (const cancel of streamCancelsRef.current.values()) cancel();
      streamCancelsRef.current.clear();
      cancelRef.current = null;
    };
  }, []);

  useEffect(() => {
    const seq = ++historySeqRef.current;
    const ctrl = new AbortController();
    setHistoryError(null);
    setContextWindow(null);

    if (!initialId) {
      setConversationId(undefined);
      setTurns([]);
      setLoadingHistory(false);
      return () => ctrl.abort();
    }

    setConversationId(initialId);
    setTurns([]);
    setLoadingHistory(true);
    (async () => {
      try {
        const messages = await request<any[]>(`/agent/conversations/${initialId}/messages`, { signal: ctrl.signal });
        if (!Array.isArray(messages)) throw new Error('对话记录格式无效');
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
            modelLabel: c.modelLabel ?? (m.model && m.model !== 'mock' ? m.model : undefined),
            done: true,
          };
        });
        if (aliveRef.current && seq === historySeqRef.current) setTurns(loaded);
      } catch (error) {
        if ((error as { name?: string })?.name === 'AbortError') return;
        if (aliveRef.current && seq === historySeqRef.current) {
          setHistoryError(friendlyError(error));
        }
      } finally {
        if (aliveRef.current && seq === historySeqRef.current) setLoadingHistory(false);
      }
    })();
    return () => ctrl.abort();
  }, [initialId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (turns.length === 0 && !thinking && !busy) {
      followOutputRef.current = true;
      setFollowingOutput(true);
      el.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (!followOutputRef.current) return;
    // One layout read per painted update; repeated smooth scrolling fights the reader.
    const frame = requestAnimationFrame(() => {
      if (followOutputRef.current) el.scrollTo({
        top: el.scrollHeight,
        behavior: busy || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [turns, thinking, busy]);

  const scrollToLatest = useCallback(() => {
    followOutputRef.current = true;
    setFollowingOutput(true);
    const element = scrollRef.current;
    if (element) element.scrollTo({
      top: element.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }, []);

  // override 是 string 时 = 程序化发送(如点"下一步"建议 chip)；onClick/onKeyDown 传的是事件,被忽略。
  const handleSubmit = useCallback(async (override?: unknown) => {
    const overrideText = typeof override === 'string' ? override : undefined;
    const text = (overrideText ?? input).trim();
    const attachments = overrideText !== undefined ? [] : pendingAttachments;
    if (!text && attachments.length === 0) return;
    if (loadingHistory || inFlightRef.current || busy) return; // 闭包里的 busy 是旧值，挡不住同 tick 双击/回车+点击 → 用同步 ref 守
    if (taskId && !gatewaySelection.connectionId) {
      toast.error('交付任务需要选择真实模型连接，请先在“模型与连接”中配置并验证');
      return;
    }
    if (!gatewaySelection.connectionId && (capabilitySelection.profileId !== 'general' || capabilitySelection.skillKeys.length > 0)) {
      toast.error('请先为专业 Agent 或技能选择模型连接');
      return;
    }
    if (gatewaySelection.connectionId && !gatewaySelection.modelId?.trim()) {
      toast.error('请先填写或选择模型 ID');
      return;
    }
    inFlightRef.current = true;

    const runId = crypto.randomUUID();
    const assistantTurnId = crypto.randomUUID();
    const userTurn: Turn = {
      id: crypto.randomUUID(),
      role: 'user',
      text,
      attachments,
      done: true,
    };
    const assistantTurn: Turn = {
      id: assistantTurnId,
      role: 'assistant',
      text: '',
      steps: [],
      done: false,
    };
    activeRunRef.current = runId;
    activeAssistantTurnIdRef.current = assistantTurnId;
    followOutputRef.current = true;
    setFollowingOutput(true);
    setTurns((t) => [...t, userTurn, assistantTurn]);
    if (overrideText === undefined) {
      clearChatDraft(getChatDraftStorage(window), activeDraftKey);
      setInput('');
      setPendingAttachments([]);
    }
    setBusy(true);
    setThinking('');
    setContextWindow(null);

    let announcedConversationId = conversationId;
    const { cancel } = streamAgentConverse(
      {
        conversationId,
        taskId,
        connectionId: gatewaySelection.connectionId,
        modelId: gatewaySelection.modelId?.trim() || undefined,
        ...(gatewaySelection.connectionId ? { profileId: capabilitySelection.profileId, skillKeys: capabilitySelection.skillKeys } : {}),
        text,
        attachments: attachments.map((a) => ({
          assetId: a.assetId,
          cdnUrl: a.cdnUrl,
          mimeType: a.mimeType,
        })),
      },
      (event: AgentEvent) => {
        if (!aliveRef.current) return;
        if (event.conversationId && !announcedConversationId) {
          announcedConversationId = event.conversationId;
          setConversationId(event.conversationId);
          onConversationCreated?.(event.conversationId);
        }

        const isActiveRun = activeRunRef.current === runId;
        if (event.type === 'context_window') {
          if (isActiveRun) {
            const status = decodeContextWindowEvent(event);
            if (status) setContextWindow(status);
          }
          return;
        }
        if (event.type === 'model_resolved') {
          setTurns((rows) => rows.map((row) => row.id === assistantTurnId ? { ...row, modelLabel: `${event.connectionName} / ${event.modelId}` } : row));
          return;
        }
        if (event.type === 'thinking_delta') {
          if (isActiveRun) setThinking((s) => s + (event.delta ?? ''));
          return;
        }
        if (event.type === 'billing_charged') {
          // 新契约为 balanceAfter；保留 balance 兼容旧 runtime。
          const bal = event.balanceAfter ?? event.balance;
          if (typeof bal === 'number') useBalanceStore.getState().setCredits(bal);
          return;
        }
        if (event.type === 'text_delta' && isActiveRun) setThinking('');
        if (event.type === 'tool_approval_request' && event.approvalId && event.toolUseId) {
          setApprovals((current) => current.some((item) => item.approvalId === event.approvalId) ? current : [...current, { approvalId: event.approvalId!, toolUseId: event.toolUseId!, toolName: event.toolName || event.name || '外部工具', input: event.input, expiresAt: event.expiresAt, status: 'pending' }]);
        }
        if (event.type === 'tool_error' && event.toolUseId) {
          setApprovals((current) => current.map((item) => item.toolUseId === event.toolUseId && item.status === 'pending' ? { ...item, status: 'cancelled' } : item));
        }

        if (event.type === 'done' && isActiveRun) {
          activeRunRef.current = null;
          activeAssistantTurnIdRef.current = null;
          inFlightRef.current = false;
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
              if (!r || !aliveRef.current) return;
              const candidates = r.extracted.filter((m) => !m.alreadyExists && m.confidence >= 0.7);
              if (candidates.length > 0) setMemorySuggestions(candidates);
            })
            .catch(() => { /* ignore */ });
          onConversationFinished?.();
        }

        setTurns((prev) => {
          const turnIndex = prev.findIndex((turn) => turn.id === assistantTurnId);
          if (turnIndex < 0) return prev;
          const next = [...prev];
          const turn = { ...prev[turnIndex] };
          next[turnIndex] = turn;

          const patchStep = (toolUseId: string | undefined, patch: Partial<AgentStep>) => {
            if (!toolUseId) return;
            const steps = [...(turn.steps ?? [])];
            const stepIndex = steps.findIndex((step) => step.toolUseId === toolUseId);
            if (stepIndex < 0) return;
            steps[stepIndex] = { ...steps[stepIndex], ...patch };
            turn.steps = steps;
          };

          switch (event.type) {
            case 'text_delta':
              // 修正后的答案开始流式输出 → 退出"校对中"状态
              if (turn.revising) turn.revising = false;
              turn.text = turn.text + (event.delta ?? '');
              break;
            case 'plan': {
              const incoming = event.steps ?? [];
              if (event.mode === 'append') {
                const ids = new Set((turn.plan ?? []).map((step) => step.id));
                turn.plan = [...(turn.plan ?? []), ...incoming.filter((step) => !ids.has(step.id))];
                turn.planStepStatus = { ...Object.fromEntries(incoming.map((step) => [step.id, 'pending' as const])), ...(turn.planStepStatus ?? {}) };
              } else {
                turn.plan = incoming;
                turn.planStepStatus = Object.fromEntries(incoming.map((step) => [step.id, 'pending' as const]));
                turn.planStepDurations = {};
              }
              break;
            }
            case 'plan_step_status': {
              const sid = (event as any).stepId as string;
              turn.planStepStatus = { ...(turn.planStepStatus ?? {}), [sid]: (event as any).status };
              const dur = (event as any).durationMs as number | undefined;
              if (typeof dur === 'number') {
                turn.planStepDurations = { ...(turn.planStepDurations ?? {}), [sid]: dur };
              }
              break;
            }
            case 'tool_use_start': {
              const steps = [...(turn.steps ?? [])];
              if (!steps.some((step) => step.toolUseId === event.toolUseId)) {
                steps.push({
                  toolUseId: event.toolUseId!,
                  name: event.name!,
                  status: 'running',
                });
              }
              turn.steps = steps;
              break;
            }
            case 'tool_use_input_complete': {
              patchStep(event.toolUseId, { input: event.input });
              break;
            }
            case 'tool_result': {
              patchStep(event.toolUseId, {
                output: event.output,
                artifacts: event.artifacts,
                durationMs: event.durationMs,
                status: 'done',
              });
              break;
            }
            case 'tool_error': {
              if (event.toolUseId) patchStep(event.toolUseId, { status: 'error', error: event.error });
              else turn.error = event.error || '任务执行失败，请检查模型和工具配置。';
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
            case 'suggestions':
              turn.suggestions = (event as any).items ?? [];
              break;
            case 'done':
            case 'message_complete':
              turn.revising = false; // 收尾清掉"校对中"指示（兜底）
              if (event.stopReason === 'max_steps') turn.error = '已达到执行步数上限，以下为部分结果。可以缩小任务范围后继续。';
              if (event.type === 'done') {
                turn.done = true;
              }
              break;
            default:
              return prev;
          }
          return next;
        });
      },
      () => {
        const registeredCancel = streamCancelsRef.current.get(runId);
        streamCancelsRef.current.delete(runId);
        if (cancelRef.current === registeredCancel) cancelRef.current = null;
        if (aliveRef.current) onRunSettled?.();
        if (!aliveRef.current || activeRunRef.current !== runId) return;

        // 连接正常结束却没有 done 时也必须解锁 composer，并把异常落到本轮而非下一轮。
        activeRunRef.current = null;
        activeAssistantTurnIdRef.current = null;
        inFlightRef.current = false;
        setBusy(false);
        setThinking('');
        setTurns((prev) => {
          const turnIndex = prev.findIndex((turn) => turn.id === assistantTurnId);
          if (turnIndex < 0 || prev[turnIndex].done) return prev;
          const next = [...prev];
          const turn = { ...prev[turnIndex] };
          turn.done = true;
          turn.revising = false;
          if (!turn.error) turn.error = '连接提前结束，请重试。已收到的部分结果保留如下。';
          next[turnIndex] = turn;
          return next;
        });
        useBalanceStore.getState().refetch().catch(() => { /* ignore */ });
        onConversationFinished?.();
      },
    );
    streamCancelsRef.current.set(runId, cancel);
    cancelRef.current = cancel;
  }, [input, pendingAttachments, conversationId, taskId, busy, loadingHistory, gatewaySelection, capabilitySelection, activeDraftKey, onConversationCreated, onConversationFinished, onRunSettled]);

  // Stable event callbacks let completed messages keep their rendered Markdown tree
  // while the composer or the current assistant message changes.
  const submitRef = useRef(handleSubmit);
  submitRef.current = handleSubmit;
  const handleSuggestion = useCallback((prompt: string) => { void submitRef.current(prompt); }, []);
  const handleFork = useCallback(async (messageId: string) => {
    if (!conversationId) return;
    if (!(await confirmDialog({ title: '在这条消息上 fork 一个新对话?', body: '会复制到此处为止的所有消息到新对话。', confirmText: 'Fork' }))) return;
    try {
      const result = await api.forkConversation(conversationId, messageId);
      if (onConversationCreated) onConversationCreated(result.id);
      else location.href = `/chat?c=${result.id}`;
    } catch (error) {
      toast.error('Fork 失败: ' + friendlyError(error));
    }
  }, [conversationId, onConversationCreated]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const nativeEvent = e.nativeEvent as KeyboardEvent;
    if (busy) return;
    if (shouldSubmitChatKey({ key: e.key, shiftKey: e.shiftKey, isComposing: nativeEvent.isComposing, keyCode: nativeEvent.keyCode }, enterSends)) {
      e.preventDefault();
      handleSubmit();
    }
  };

  // 停止生成：取消 SSE + 本地收尾(后端 AbortError 分支不再回推事件，所以 UI 自己收尾)。
  const handleStop = useCallback(() => {
    const runId = activeRunRef.current;
    const assistantTurnId = activeAssistantTurnIdRef.current;
    cancelRef.current?.();
    if (runId) streamCancelsRef.current.delete(runId);
    cancelRef.current = null;
    activeRunRef.current = null;
    activeAssistantTurnIdRef.current = null;
    inFlightRef.current = false;
    setBusy(false);
    setThinking('');
    setApprovals((current) => current.map((item) => item.status === 'pending' ? { ...item, status: 'cancelled' } : item));
    setTurns((prev) => {
      if (!assistantTurnId) return prev;
      const turnIndex = prev.findIndex((turn) => turn.id === assistantTurnId);
      if (turnIndex < 0) return prev;
      const next = [...prev];
      const turn = { ...prev[turnIndex] };
      if (turn.role === 'assistant' && !turn.done) {
        turn.done = true;
        turn.revising = false;
        turn.text = (turn.text ? turn.text + '\n\n' : '') + '（已停止）';
        next[turnIndex] = turn;
      }
      return next;
    });
    requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
  }, []);

  const empty = turns.length === 0;
  const composerControlsDisabled = busy || loadingHistory;

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-white">
      {memorySuggestions && memorySuggestions.length > 0 && (
        <MemorySuggestionToast
          suggestions={memorySuggestions}
          onSaved={() => setMemorySuggestions(null)}
          onDismiss={() => setMemorySuggestions(null)}
        />
      )}
      <div ref={scrollRef} onScroll={(event) => {
        const el = event.currentTarget;
        const next = isNearChatBottom(el);
        followOutputRef.current = next;
        setFollowingOutput(next);
      }} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8" aria-busy={loadingHistory}>
        <div className="mx-auto max-w-[760px]">
          {loadingHistory ? (
            <div className="flex min-h-48 items-center justify-center" role="status" aria-live="polite">
              <div className="inline-flex items-center gap-2 text-sm text-ink-500">
                <LoaderCircle size={15} className="animate-spin text-claude-600" aria-hidden="true" />
                正在加载对话记录…
              </div>
            </div>
          ) : historyError && empty ? (
            <div className="mx-auto my-12 max-w-md rounded-xl border border-claude-200 bg-claude-50 px-4 py-3 text-sm text-ink-700" role="alert">
              <div className="font-medium text-ink-900">对话记录加载失败</div>
              <div className="mt-1 text-xs text-ink-500">{historyError}。你仍可继续发送消息，刷新页面可重试加载。</div>
            </div>
          ) : empty ? (
            taskId ? <div className="py-6 text-sm leading-7 text-ink-600"><h3 className="font-semibold text-ink-900">按已确认方案开始交付</h3><p className="mt-2">商品资料与方案会随本任务提交。选择真实模型连接，确认下方任务说明后发送。</p><p className="mt-2 text-xs text-ink-400">结果会保存为待审核产物；缺少服务或数据时会明确说明。也可以在右侧补充人工产物。</p></div> : <EmptyState onPick={(prompt) => handleSubmit(prompt)} />
          ) : null}
          {turns.map((t) => (
            <TurnBubble
              key={t.id}
              turn={t}
              onSuggestion={handleSuggestion}
              canFork={!!conversationId && t.done === true}
              onFork={handleFork}
            />
          ))}
          {approvals.length > 0 && <div className="my-5 space-y-3" aria-label="工具调用确认">{approvals.map((approval) => <ToolApprovalCard key={approval.approvalId} approvalId={approval.approvalId} toolName={approval.toolName} input={approval.input} expiresAt={approval.expiresAt} status={approval.status} onDecided={(status) => setApprovals((current) => current.map((item) => item.approvalId === approval.approvalId ? { ...item, status } : item))} />)}</div>}
          {thinking && (
            <div className="my-5 flex items-center gap-2 text-xs text-ink-500">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-claude-50 text-claude-700"><Sparkles size={13} aria-hidden="true" /></span>
              {thinking}<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-claude-500" aria-hidden="true" />
            </div>
          )}
        </div>
        {!followingOutput && turns.length > 0 && (
          <div className="pointer-events-none sticky bottom-2 z-10 flex justify-center">
            <button
              type="button"
              onClick={scrollToLatest}
              aria-label="跳到最新消息"
              className="pointer-events-auto inline-flex h-9 items-center gap-1.5 rounded-full border border-cream-400 bg-white px-3 text-xs font-medium text-ink-600 shadow-card hover:border-ink-300 hover:text-ink-900"
            >
              <ArrowUp size={13} className="rotate-180" aria-hidden="true" />
              {busy ? '查看最新进度' : '回到最新'}
            </button>
          </div>
        )}
      </div>

      <div className="shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 sm:px-8 sm:pb-6">
        <div className="mx-auto max-w-[760px]">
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
                        aria-label="移除附件"
                        className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-ink-900 text-white shadow-soft"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="material-inset rounded-[24px] border border-transparent p-3 transition-[border-color,box-shadow] focus-within:border-claude-300 focus-within:shadow-ringClaude sm:p-4">
            <GatewaySelector value={gatewaySelection} onChange={setGatewaySelection} disabled={composerControlsDisabled} />
            <AgentCapabilitySelector value={capabilitySelection} onChange={setCapabilitySelection} disabled={composerControlsDisabled} hasConnection={!!gatewaySelection.connectionId} />
            <textarea
              ref={textareaRef}
              aria-label="任务描述"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              disabled={loadingHistory}
              placeholder={loadingHistory ? '正在加载对话记录…' : busy ? '正在执行，可先起草下一条消息…' : '描述你想完成的事，剩下的交给 Neptune…'}
              className="max-h-40 min-h-[56px] w-full resize-none bg-transparent px-2 py-2 text-sm leading-6 text-ink-900 outline-none placeholder:text-ink-400"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <CompactUploader onUploaded={(f) => setPendingAttachments((a) => [...a, f])} disabled={composerControlsDisabled} />
              <div className="flex items-center gap-3">
                <span className="hidden text-[11px] text-ink-400 md:inline">
                  {busy ? '回复生成中，可继续起草' : <>Enter 发送 <span className="mx-1 text-ink-300">·</span> Shift + Enter 换行</>}
                </span>
                {busy ? (
                  <button
                    onClick={handleStop}
                    title="停止生成"
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-red-600 px-4 text-sm font-medium text-white shadow-soft hover:bg-red-700"
                  >
                    <Square size={12} fill="currentColor" aria-hidden="true" />
                    停止
                  </button>
                ) : (
                  <button
                    onClick={handleSubmit}
                    disabled={loadingHistory || (!input.trim() && pendingAttachments.length === 0)}
                    aria-label="发送消息"
                    title="发送"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-ink-900 text-white shadow-soft hover:bg-ink-800 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-white"
                  >
                    <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>
          <ContextWindowNotice status={contextWindow} />
        </div>
      </div>
    </div>
  );
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  const [greeting, setGreeting] = useState('你好');
  useEffect(() => {
    const h = new Date().getHours();
    setGreeting(h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : h < 22 ? '晚上好' : '夜深了');
  }, []);

  const examples: Array<{ text: string; category: string; icon: React.ReactNode }> = [
    { text: '帮我生成一张白底商品图', category: '商品图', icon: <Camera size={16} /> },
    { text: '我想做一个 yoga mat 的 listing，市场 US', category: 'Listing', icon: <FileText size={16} /> },
    { text: '帮我做一个无线耳机品类的选品调研', category: '选品调研', icon: <SearchIcon size={16} /> },
    { text: '把这张图换成北欧家居场景', category: '场景改图', icon: <WandSparkles size={16} /> },
  ];

  return (
    <div className="mx-auto max-w-2xl px-1 py-2 text-center sm:py-10">
      <div className="tone-lavender mx-auto flex h-12 w-12 items-center justify-center rounded-[18px] text-ink-900 shadow-soft sm:h-16 sm:w-16 sm:rounded-[22px]">
        <Bot size={30} strokeWidth={1.6} aria-hidden="true" />
      </div>
      <p className="mt-4 text-[10px] font-medium tracking-[0.16em] text-ink-400 sm:mt-5 sm:text-xs">YOUR CREATIVE PARTNER</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-ink-900 sm:text-[32px] sm:leading-tight">
        {greeting}，让想法开始发生。
      </h1>
      <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-ink-500">
        一个目标，一次对话。让 Agent 为你连接灵感与执行。
      </p>
      <div className="mt-6 grid grid-cols-2 gap-2 sm:mt-8 sm:gap-3">
        {examples.map((e, index) => (
          <button
            key={e.text}
            onClick={() => onPick(e.text)}
            className={`group flex min-h-[96px] items-center gap-3 rounded-[20px] border border-white/50 p-3 text-left shadow-soft transition-[box-shadow,transform] hover:-translate-y-0.5 hover:shadow-card sm:rounded-[22px] sm:p-4 ${['tone-lavender', 'tone-butter', 'tone-mint', 'tone-peach'][index]}`}
          >
            <span className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white/65 text-ink-700 shadow-soft sm:flex">
              {e.icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-medium text-ink-500">{e.category}</div>
              <div className="mt-1 text-xs font-medium leading-5 text-ink-800 sm:text-sm">{e.text}</div>
            </div>
            <ArrowUp size={14} className="hidden shrink-0 rotate-45 text-ink-300 group-hover:text-ink-600 sm:block" aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="mt-5 inline-flex items-center gap-2 text-[11px] text-ink-400">
        <Sparkles size={13} className="text-claude-600" aria-hidden="true" />
        Agent 会自动规划步骤并调用已连接工具
      </div>
    </div>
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
        aria-label="上传附件"
        title="上传文件"
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-ink-500 hover:bg-cream-200 hover:text-ink-900 disabled:opacity-50"
      >
        <Paperclip size={15} aria-hidden="true" />
        <span className="hidden sm:inline">附件</span>
      </button>
      <button
        type="button"
        onClick={() => folderRef.current?.click()}
        disabled={disabled || busy}
        title="上传整个文件夹(自动跳过隐藏/系统文件，最多 60 份)"
        aria-label="上传文件夹"
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-ink-500 hover:bg-cream-200 hover:text-ink-900 disabled:opacity-50"
      >
        <FolderOpen size={15} aria-hidden="true" />
        <span className="hidden sm:inline">文件夹</span>
      </button>
      {busy && <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-ink-400"><LoaderCircle size={12} className="animate-spin" aria-hidden="true" />{batch!.done}/{batch!.total}</span>}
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

const MemoPlanDAG = memo(PlanDAG);
const MemoParallelStepGrid = memo(ParallelStepGrid);
const MemoToolStepCard = memo(ToolStepCard);
const MemoBrowserLiveView = memo(BrowserLiveView);

const TurnBubble = memo(function TurnBubble({ turn, canFork, onFork, onSuggestion }: { turn: Turn; canFork?: boolean; onFork?: (messageId: string) => void; onSuggestion?: (prompt: string) => void }) {
  if (turn.role === 'user') {
    return (
      <div className="group my-5 flex justify-end">
        <div className="tone-lavender relative max-w-[88%] rounded-[22px] rounded-br-md px-5 py-3.5 sm:max-w-[80%]">
          {turn.attachments && turn.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {turn.attachments.map((a, i) => {
                const mt = a.mimeType ?? '';
                if (/^image\//.test(mt)) {
                  /* eslint-disable-next-line @next/next/no-img-element */
                  return <img key={i} src={a.cdnUrl} alt="" className="h-24 w-24 rounded-lg object-cover" />;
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
          <div className="whitespace-pre-wrap text-[14px] leading-6 text-ink-900">{turn.text}</div>
          {canFork && (
            <button
              onClick={() => onFork?.(turn.id)}
              title="从这里 fork 一个新对话试另一个方向"
              className="absolute -bottom-3 left-0 rounded-md border border-cream-400 bg-white px-2 py-1 text-[11px] text-ink-500 opacity-0 shadow-soft hover:border-ink-300 hover:text-ink-800 focus:opacity-100 group-hover:opacity-100"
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
    <div className="group my-6 flex items-start gap-3">
      <div className="tone-lavender mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-ink-900">
        <Bot size={14} aria-hidden="true" />
      </div>
      <div className="relative min-w-0 max-w-full flex-1 space-y-3">
        {turn.plan && turn.plan.length > 1 && <MemoPlanDAG plan={turn.plan} steps={turn.steps ?? []} stepStatus={turn.planStepStatus} stepDurations={turn.planStepDurations} />}
        {hasParallel ? (
          <MemoParallelStepGrid steps={turn.steps ?? []} plan={turn.plan!} />
        ) : (
          turn.steps?.map((s) => <MemoToolStepCard key={s.toolUseId} step={s} />)
        )}
        {turn.browserFrame && <MemoBrowserLiveView frame={turn.browserFrame} live={!turn.done} />}
        {!turn.done && !turn.text && !turn.error && !turn.revising && !turn.steps?.length && (
          <div role="status" className="inline-flex items-center gap-2 text-xs text-ink-500">
            <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />Agent 正在准备响应…
          </div>
        )}
        {turn.revising && !turn.text && (
          <div className="inline-flex items-center gap-1.5 text-xs text-ink-500 mt-1">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-ink-400 animate-pulse" />
            正在校对…
          </div>
        )}
        {turn.modelLabel && <p className="mb-2 break-all text-[10px] text-ink-400">{turn.modelLabel}</p>}
        {turn.error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-6 text-rose-700">{turn.error}</p>}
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
              className="group/sg inline-flex items-center gap-1.5 rounded-md border border-cream-400 bg-white px-2.5 py-1.5 text-xs text-ink-700 hover:border-claude-400 hover:bg-claude-50 hover:text-claude-700"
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
                onClick={() => onFork?.(turn.id)}
                title="从这里 fork 一个新对话试另一个方向"
                className="rounded-md border border-cream-400 bg-white px-2 py-1 text-[11px] text-ink-600 shadow-soft hover:border-ink-300 hover:text-ink-900"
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
});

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
    <div className="tone-butter rounded-[20px] border border-white/60 p-4">
      <div className="mb-3 flex items-center justify-between text-[11px] font-medium text-ink-500">
        <span className="inline-flex items-center gap-1.5"><Sparkles size={13} className="text-claude-600" aria-hidden="true" />任务规划 · {plan.length} 步</span>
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
                    className={`whitespace-nowrap rounded-md border px-3 py-1.5 text-xs ${color}`}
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
        <div key={li} className={layer.length > 1 ? 'grid grid-cols-1 gap-3 sm:grid-cols-2' : 'space-y-3'}>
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
    <div className="max-w-xl overflow-hidden rounded-lg border border-cream-400 bg-cream-50 shadow-soft">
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
    step.status === 'error' ? 'bg-red-50 border-red-200'
    : step.status === 'done' ? 'bg-white border-cream-400'
    : 'bg-cream-100 border-cream-400';
  const dur = formatDuration(step.durationMs);
  return (
    <div className={`rounded-lg border p-3.5 ${color}`}>
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-cream-200 text-ink-500"><Wrench size={13} aria-hidden="true" /></span>
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            step.status === 'done' ? 'bg-emerald-500'
            : step.status === 'error' ? 'bg-red-500'
            : 'animate-pulse bg-claude-500'
          }`}></span>
          <span className="truncate font-medium text-ink-800">{label}</span>
          {/* Provenance badge — reads tool_result envelope when Stream B has wrapped it.
              Silent no-op for legacy raw outputs so it never breaks the trace. */}
          <InlineProvenanceBadgeFromPayload payload={step.output} />
          {dur && <span className="text-ink-400 text-xs">· {dur}</span>}
        </div>
        <span className="shrink-0 font-mono text-[10px] text-ink-400">{step.name}</span>
      </div>

      {step.input && (
        <details className="text-xs text-ink-500 mb-3">
          <summary className="cursor-pointer hover:text-ink-700 select-none">输入参数</summary>
          <pre className="mt-1.5 p-2 bg-cream-100 rounded font-mono text-[11px] overflow-x-auto">
            {JSON.stringify(step.input, null, 2)}
          </pre>
        </details>
      )}

      {step.error && <div className="text-sm text-red-700">{step.error}</div>}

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

      <div className="grid grid-cols-2 gap-2 mb-3 sm:grid-cols-4">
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
    <div className="absolute left-3 right-3 top-3 z-30 max-h-[calc(100%-1.5rem)] w-auto overflow-y-auto rounded-xl border border-claude-300 bg-white p-4 shadow-soft animate-in slide-in-from-top-2 duration-300 sm:left-auto sm:w-96">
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
