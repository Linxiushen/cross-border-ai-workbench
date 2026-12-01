'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Clock3, ShieldCheck, X } from 'lucide-react';
import { Button } from '@/components/ui/primitives';
import { agentApprovalsApi, type AgentApprovalDecision, type AgentApprovalStatus } from '@/lib/agent-approvals-api';
import { friendlyError } from '@/lib/error-message';

export interface ToolApprovalCardProps {
  approvalId: string;
  toolName: string;
  input: unknown;
  expiresAt?: string | Date;
  status?: AgentApprovalStatus;
  onDecided?: (status: AgentApprovalDecision | 'expired') => void;
}

const STATUS_TEXT: Record<AgentApprovalStatus, string> = {
  pending: '等待你的确认', approved: '已允许本次调用', rejected: '已拒绝本次调用', expired: '确认已过期', cancelled: '任务已停止',
};

/** Each approval owns its request state, including when React reuses a list slot. */
export function ToolApprovalCard(props: ToolApprovalCardProps) {
  return <ApprovalCard key={props.approvalId} {...props} />;
}

function ApprovalCard({ approvalId, toolName, input, expiresAt, status = 'pending', onDecided }: ToolApprovalCardProps) {
  const [localStatus, setLocalStatus] = useState<AgentApprovalStatus>(status);
  const [action, setAction] = useState<AgentApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const mounted = useRef(false);
  const requestController = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const callback = useRef(onDecided);
  const titleId = useId();
  const errorId = useId();
  callback.current = onDecided;
  // A parent cancellation or persisted decision takes precedence over stale UI.
  const currentStatus = status === 'pending' ? localStatus : status;
  const parsedExpiry = expiresAt instanceof Date ? expiresAt.getTime() : expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const deadline = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
  const secondsLeft = deadline === null ? null : Math.max(0, Math.ceil((deadline - clock) / 1000));

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requestController.current?.abort(); };
  }, []);

  useEffect(() => {
    if (status !== 'pending') {
      requestController.current?.abort();
      setLocalStatus(status);
      setAction(null);
      setError(null);
    }
  }, [status]);

  useEffect(() => {
    if (currentStatus !== 'pending' || deadline === null) return;
    const tick = () => {
      const now = Date.now();
      setClock(now);
      // Let an already submitted decision receive its authoritative response.
      if (now >= deadline && !locked.current) {
        setLocalStatus('expired');
        callback.current?.('expired');
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [currentStatus, deadline]);

  let formattedInput: string;
  try { formattedInput = JSON.stringify(input ?? {}, null, 2) ?? '{}'; }
  catch { formattedInput = '参数无法显示；请拒绝本次调用并重新发起任务。'; }

  const decide = async (decision: AgentApprovalDecision) => {
    if (locked.current || currentStatus !== 'pending') return;
    if (deadline !== null && Date.now() >= deadline) {
      setLocalStatus('expired'); callback.current?.('expired'); return;
    }
    const controller = new AbortController();
    requestController.current = controller;
    locked.current = true;
    setAction(decision); setError(null);
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);
    try {
      const result = await agentApprovalsApi.decide(approvalId, decision, controller.signal);
      if (!mounted.current || requestController.current !== controller || controller.signal.aborted) return;
      if (result.status !== 'approved' && result.status !== 'rejected') throw new Error('审批服务未返回有效决定，请重新检查任务状态');
      setLocalStatus(result.status);
      callback.current?.(result.status);
    } catch (cause) {
      if (!mounted.current || requestController.current !== controller || (controller.signal.aborted && !timedOut)) return;
      const failure = cause as { status?: number; detail?: string; message?: string };
      const detail = failure.detail || failure.message || '';
      // These states come from the authenticated server, never from a guessed decision.
      const knownState = [400, 409].includes(failure.status ?? 0)
        ? /approval already approved/i.test(detail) ? 'approved'
          : /approval already rejected/i.test(detail) ? 'rejected'
            : /approval (?:already )?expired|审批.*过期/i.test(detail) ? 'expired' : null
        : null;
      if (knownState) { setLocalStatus(knownState); callback.current?.(knownState); }
      else setError(timedOut ? '确认请求超时，结果尚未核实。请重试或检查任务状态。' : friendlyError(cause, '确认未完成，请重试或检查任务状态。'));
    } finally {
      window.clearTimeout(timer);
      if (requestController.current === controller) {
        requestController.current = null;
        locked.current = false;
        if (mounted.current) setAction(null);
      }
    }
  };

  const pending = currentStatus === 'pending';
  const confirmed = currentStatus === 'approved';
  const Icon = confirmed ? Check : currentStatus === 'rejected' || currentStatus === 'cancelled' ? X : pending ? ShieldCheck : Clock3;
  return <section aria-labelledby={titleId} aria-busy={!!action} className="material-card tone-mint min-w-0 rounded-2xl p-4">
    <div className="flex items-start gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/80 text-ink-700 shadow-soft"><Icon size={17} aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <p id={titleId} className="text-sm font-semibold text-ink-900">{STATUS_TEXT[currentStatus]}</p>
        <p className="mt-1 break-all font-mono text-xs leading-5 text-ink-700">{toolName}</p>
      </div>
      {pending && secondsLeft !== null && <span className="flex shrink-0 items-center gap-1 pt-1 text-[11px] tabular-nums text-ink-500" aria-label={`确认剩余 ${secondsLeft} 秒`}><Clock3 size={12} aria-hidden />{Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</span>}
    </div>
    <p className="mt-3 text-xs leading-6 text-ink-600">{pending ? '请核对工具和参数。允许后仅执行本次调用，参数可能发送到对应服务。' : confirmed ? '确认已提交，工具的执行结果将显示在任务轨道中。' : currentStatus === 'expired' ? '此请求已超过确认时限，请重新发起任务。' : currentStatus === 'cancelled' ? '此卡片不再接受确认，请检查任务轨道中的最终状态。' : '拒绝决定已提交，Agent 将收到此反馈。'}</p>
    <details className="material-inset mt-3 min-w-0 rounded-xl px-3 py-2">
      <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1.5 rounded text-xs font-medium text-ink-700 focus-visible:outline-none focus-visible:shadow-ringClaude"><ChevronDown size={13} aria-hidden />查看本次调用参数</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all pb-2 font-mono text-[11px] leading-5 text-ink-600">{formattedInput}</pre>
    </details>
    {error && <p id={errorId} role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs leading-6 text-rose-700">{error}</p>}
    {pending && <div className="mt-4 flex flex-wrap gap-2" aria-describedby={error ? errorId : undefined}>
      <Button type="button" className="min-h-11" loading={action === 'approved'} disabled={!!action} onClick={() => void decide('approved')} aria-label={`允许本次调用 ${toolName}`}><Check size={14} aria-hidden />{error ? '重试允许本次调用' : '允许本次调用'}</Button>
      <Button type="button" variant="secondary" className="min-h-11" loading={action === 'rejected'} disabled={!!action} onClick={() => void decide('rejected')} aria-label={`拒绝本次调用 ${toolName}`}><X size={14} aria-hidden />{error ? '重试拒绝' : '拒绝'}</Button>
    </div>}
    {!pending && <p role="status" aria-live="polite" className={`mt-3 text-xs font-medium ${confirmed ? 'text-emerald-800' : 'text-ink-600'}`}>{STATUS_TEXT[currentStatus]}</p>}
  </section>;
}
