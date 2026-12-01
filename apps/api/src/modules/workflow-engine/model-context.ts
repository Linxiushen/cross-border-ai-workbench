import { ActionContext } from './types';
import { WorkflowError } from './retry/errors';

/** A node may override its workflow's connection, but another connection must
 * not accidentally inherit a model alias belonging to the previous one. */
export function workflowModelContext(params: Record<string, any>, ctx: ActionContext) {
  const connectionId = params.connectionId ?? ctx.modelConnectionId;
  const modelId = params.modelId ?? (params.connectionId != null && params.connectionId !== ctx.modelConnectionId ? undefined : ctx.modelId);
  if (connectionId !== undefined && (typeof connectionId !== 'string' || !connectionId.trim() || connectionId.length > 200)) {
    throw new WorkflowError('validation', 'Invalid workflow model connection');
  }
  if (modelId !== undefined && (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 200 || !connectionId)) {
    throw new WorkflowError('validation', 'An explicit model requires a valid workflow model connection');
  }
  return { tenantId: ctx.tenantId, userId: ctx.userId, signal: ctx.signal, connectionId, modelId };
}
