import { BadRequestException } from '@nestjs/common';
import { Subscriber } from 'rxjs';
import type { AgentEvent } from '../../mcp/mcp.types';
import type { PrismaService } from '../../common/prisma.service';
import type { AgentService } from '../agent/agent.service';
import type { EvalCase, EvalCaseResult } from './eval.types';

export const MAX_EVAL_RUN_MS = 3_600_000;
/** Audited local calculations/rules only: no writes, remote MCP, nested LLMs or media generation. */
export const EVAL_SAFE_TOOL_NAMES: readonly string[] = Object.freeze([
  'fba_profit_calculator', 'breakeven_acos', 'inventory_reorder_point',
  'ppc_bid_calculator', 'tacos_analyzer', 'breakeven_units', 'coupon_promo_roi',
  'profit_margin_waterfall', 'dimensional_weight_calculator', 'roi_payback_calculator',
  'restricted_words_checker',
]);
const MAX_OUTPUT_CHARS = 200_000;
const bounded = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = Number(raw);
  return raw?.trim() && Number.isFinite(value) ? Math.max(min, Math.min(Math.floor(value), max)) : fallback;
};

export const evalBudgets = () => ({
  caseTimeoutMs: bounded(process.env.EVAL_CASE_TIMEOUT_MS, 120_000, 1_000, 300_000),
  runTimeoutMs: bounded(process.env.EVAL_RUN_TIMEOUT_MS, 900_000, 1_000, MAX_EVAL_RUN_MS),
  maxCases: bounded(process.env.EVAL_MAX_CASES, 100, 1, 200),
});

export class EvalRunTimeoutError extends Error {
  constructor() { super('评测运行超时'); this.name = 'EvalRunTimeoutError'; }
}
class EvalCaseTimeoutError extends Error {
  constructor() { super('评测用例超时'); this.name = 'EvalCaseTimeoutError'; }
}

/** Validate stored datasets too; DTO validation alone cannot protect legacy rows. */
export function normalizeEvalCases(raw: unknown, maxCases = evalBudgets().maxCases): EvalCase[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > maxCases) throw new BadRequestException(`评测集需包含 1–${maxCases} 条用例`);
  const ids = new Set<string>();
  return raw.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('评测用例格式无效');
    const c = value as Record<string, unknown>;
    if (typeof c.id !== 'string' || !c.id.trim() || c.id.length > 128 || ids.has(c.id.trim())) throw new BadRequestException('评测用例 ID 必须非空、唯一且不超过 128 字符');
    if (typeof c.prompt !== 'string' || !c.prompt.trim() || c.prompt.length > 20_000) throw new BadRequestException('评测提示词必须非空且不超过 20000 字符');
    ids.add(c.id.trim());
    const result: EvalCase = { id: c.id.trim(), prompt: c.prompt };
    for (const key of ['expectedTools', 'mustContain', 'mustNotContain'] as const) {
      const terms = c[key];
      if (terms === undefined) continue;
      if (!Array.isArray(terms) || terms.length > 50 || terms.some((term) => typeof term !== 'string' || !term.trim() || term.length > 1000)) throw new BadRequestException(`评测断言 ${key} 格式无效`);
      result[key] = [...new Set(terms as string[])];
    }
    if (c.rubric !== undefined) {
      if (typeof c.rubric !== 'string' || c.rubric.length > 4000) throw new BadRequestException('评测评分说明格式无效');
      result.rubric = c.rubric;
    }
    return result;
  });
}

export function interruptedEvalCase(c: EvalCase, message: string, errorCode: EvalCaseResult['errorCode'] = 'canceled'): EvalCaseResult {
  return { caseId: c.id, passed: false, score: 0, toolsCalled: [], output: '', failures: [message], errorCode, durationMs: 0 };
}

export async function executeEvalCase(
  prisma: PrismaService,
  agent: AgentService,
  c: EvalCase,
  opts: { tenantId: string; userId: string; connectionId: string; modelId: string; signal: AbortSignal; caseTimeoutMs: number },
): Promise<EvalCaseResult> {
  const started = Date.now();
  const ctrl = new AbortController();
  const relay = () => ctrl.abort(opts.signal.reason);
  opts.signal.addEventListener('abort', relay, { once: true });
  if (opts.signal.aborted) relay();
  const timer = setTimeout(() => ctrl.abort(new EvalCaseTimeoutError()), opts.caseTimeoutMs);
  const toolsCalled: string[] = [];
  const failures: string[] = [];
  let output = '';
  let modelResolved = false;
  let terminalSucceeded = false;
  let errorCode: EvalCaseResult['errorCode'];
  const fail = (code: NonNullable<EvalCaseResult['errorCode']>, message: string) => {
    errorCode ??= code;
    if (!failures.includes(message)) failures.push(message);
  };
  const canceled = () => {
    const reason = ctrl.signal.reason;
    fail(reason instanceof EvalCaseTimeoutError ? 'case_timeout' : reason instanceof EvalRunTimeoutError ? 'run_timeout' : 'canceled',
      reason instanceof EvalCaseTimeoutError ? '用例执行超时' : reason instanceof EvalRunTimeoutError ? '评测运行超时' : '评测执行已取消');
  };

  try {
    ctrl.signal.throwIfAborted();
    // Keep pending DB mutations awaited even when a deadline expires.
    const conversation = await prisma.conversation.create({ data: { tenantId: opts.tenantId, userId: opts.userId, title: `[eval] ${c.id}`, archived: true } });
    ctrl.signal.throwIfAborted();
    await new Promise<void>((resolve) => {
      let settled = false;
      let observer: Subscriber<AgentEvent>;
      const finish = () => {
        if (settled) return;
        settled = true;
        ctrl.signal.removeEventListener('abort', abort);
        observer?.unsubscribe();
        resolve();
      };
      const abort = () => { canceled(); finish(); };
      observer = new Subscriber<AgentEvent>({
        next: (event) => {
          if (event.type === 'model_resolved') {
            modelResolved = event.connectionId === opts.connectionId && event.modelId === opts.modelId;
            if (!modelResolved) { fail('model_mismatch', '实际运行未使用所选模型连接和模型'); finish(); }
          } else if (event.type === 'tool_use_start') {
            if (toolsCalled.length < 256) toolsCalled.push(event.name);
          } else if (event.type === 'tool_error') {
            fail('tool_failed', '工具执行失败；本用例不能作为成功结果');
          } else if (event.type === 'tool_approval_request') {
            fail('approval_required', '此工具需要交互审批，请在 Agent 对话中执行'); finish();
          } else if (event.type === 'message_revise') {
            output = ''; terminalSucceeded = false;
          } else if (event.type === 'text_delta') {
            if (output.length + event.delta.length > MAX_OUTPUT_CHARS) { fail('output_limit', '评测输出超过允许长度'); finish(); }
            else output += event.delta;
          } else if (event.type === 'message_complete') {
            terminalSucceeded = event.stopReason === 'end_turn';
            if (['max_steps', 'error', 'rejected'].includes(event.stopReason)) fail('execution_failed', `执行未成功结束：${event.stopReason}`);
          }
        },
        error: () => { fail('execution_failed', 'Agent 执行失败'); finish(); },
        complete: finish,
      });
      ctrl.signal.addEventListener('abort', abort, { once: true });
      if (ctrl.signal.aborted) { abort(); return; }
      try {
        agent.converse({ conversationId: conversation.id, tenantId: opts.tenantId, userId: opts.userId, userText: c.prompt,
          connectionId: opts.connectionId, modelId: opts.modelId, allowedToolNames: [...EVAL_SAFE_TOOL_NAMES], interactiveApprovals: false }).subscribe(observer);
      } catch { fail('execution_failed', 'Agent 执行准备失败'); finish(); }
    });
    if (ctrl.signal.aborted) canceled();
    if (!modelResolved) fail('model_unattested', '执行流未确认所选模型');
    if (!terminalSucceeded) fail('execution_failed', '执行流未返回成功结束状态');
  } catch {
    if (ctrl.signal.aborted) canceled();
    else fail('execution_failed', '评测用例准备或执行失败');
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener('abort', relay);
  }

  const assertionFailures: string[] = [];
  for (const tool of c.expectedTools ?? []) if (!toolsCalled.includes(tool)) assertionFailures.push(`missing tool: ${tool}`);
  for (const term of c.mustContain ?? []) if (!output.includes(term)) assertionFailures.push(`output missing: "${term}"`);
  for (const term of c.mustNotContain ?? []) if (output.includes(term)) assertionFailures.push(`output contains forbidden: "${term}"`);
  const total = (c.expectedTools?.length ?? 0) + (c.mustContain?.length ?? 0) + (c.mustNotContain?.length ?? 0);
  const score = errorCode ? 0 : total ? Math.max(0, 1 - assertionFailures.length / total) : 1;
  failures.push(...assertionFailures);
  return { caseId: c.id, passed: !failures.length, score: +score.toFixed(2), toolsCalled, output: output.slice(0, 500), failures,
    ...(errorCode ? { errorCode } : {}), durationMs: Date.now() - started };
}
