import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { WorkflowError } from '../retry/errors';

/**
 * try_catch action (Stream A).
 *
 * Acts as a SCOPE marker: nodes that share the same `params.scopeId` and have
 * `tryScope === scopeId` set on them are inside this try. The executor
 * intercepts their failures and routes control to the catch path instead of
 * fail-fasting the whole run. The try_catch node itself is a noop pass-through
 * at runtime — the magic lives in the executor's per-layer error routing.
 *
 * params:
 *   scopeId:       string (required) — opaque id that matches WorkflowNode.tryScope
 *   catchNodeId:   string (required) — node id of the catch handler to jump to on failure
 *
 * outputs:
 *   scopeId
 *   activated:     false (true only after a catch fires; written by executor)
 */
@Injectable()
export class TryCatchAction implements WorkflowAction {
  type = 'try_catch' as const;
  description = 'Try/catch 区域边界:把子图包裹起来,失败时路由到 catch 而不是 fail-fast';
  paramsSchema = {
    scopeId: { type: 'string', required: true, description: '与节点 tryScope 字段对齐的作用域 id' },
    catchNodeId: { type: 'string', required: true, description: '失败时跳转的 catch 节点 id' },
  };

  async execute(params: Record<string, any>, _ctx: ActionContext): Promise<ActionResult> {
    return {
      outputs: { scopeId: String(params.scopeId ?? ''), activated: false },
      summary: 'try_catch boundary entered',
    };
  }
}

/**
 * throw action (Stream A).
 *
 * Raises a typed WorkflowError; can be caught by an enclosing try_catch scope
 * or surface to the run as a fatal failure.
 *
 * params:
 *   code:    string (required)   typed error code (see retry/errors.ts)
 *   message: string (required)   human-readable message
 *   details: object?             arbitrary detail payload
 *   retryable: boolean?          override default retryability
 */
@Injectable()
export class ThrowAction implements WorkflowAction {
  type = 'throw' as const;
  description = '主动抛出一个 typed error;可被外层 try_catch 捕获,否则整 run fail';
  paramsSchema = {
    code:    { type: 'string', required: true, description: 'WorkflowErrorCode 之一,如 validation / thrown' },
    message: { type: 'string', required: true, description: '人类可读说明' },
    details: { type: 'object', description: '附加上下文,JSON' },
    retryable: { type: 'boolean', description: '覆盖默认 retryable' },
  };

  async execute(params: Record<string, any>, _ctx: ActionContext): Promise<ActionResult> {
    const code = String(params.code ?? 'thrown') as any;
    const msg = String(params.message ?? 'workflow throw');
    throw new WorkflowError(code, msg, {
      retryable: typeof params.retryable === 'boolean' ? params.retryable : undefined,
      details: (params.details && typeof params.details === 'object') ? params.details : undefined,
    });
  }
}
