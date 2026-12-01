import { BadRequestException } from '@nestjs/common';

export function validateKnowledgeTags(tags: unknown): void {
  if (tags === undefined) return;
  if (!Array.isArray(tags) || tags.length > 32 || tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag.length > 64)) {
    throw new BadRequestException('知识标签最多 32 项，每项需为 1–64 字符');
  }
}

export function validateRetrievalQuery(query: unknown): void {
  if (typeof query !== 'string' || !query.trim() || query.length > 4000) throw new BadRequestException('检索问题需为 1–4000 字符');
}

/** Identity, model selection and cancellation inherited from the owning task. */
export interface RetrievalExecutionContext {
  tenantId: string;
  userId?: string;
  connectionId?: string;
  modelId?: string;
  signal?: AbortSignal;
}

export function retrievalContext(input: RetrievalExecutionContext): RetrievalExecutionContext {
  if (input.connectionId !== undefined && !input.connectionId.trim()) {
    throw new BadRequestException('请选择有效的模型连接');
  }
  if (input.modelId !== undefined && input.connectionId === undefined) {
    throw new BadRequestException('模型必须关联所选租户连接');
  }
  return {
    tenantId: input.tenantId,
    userId: input.userId,
    connectionId: input.connectionId,
    modelId: input.modelId,
    signal: input.signal,
  };
}
