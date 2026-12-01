import { Injectable, Optional } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction, WorkflowNodeType } from '../types';
import { MCPRegistry } from '../../../mcp/mcp.registry';

/**
 * MCP-tool-backed actions —— 把已有的 14 个 MCP tool 暴露给 workflow.
 *
 * 用法 (在 workflow JSON 里):
 *   { id: 'r1', type: 'image_generate', params: { feature_code: 'v01_ai_model', prompt: '...' } }
 *
 * Action 接到调用后:
 *   1. resolve template (executor 已做)
 *   2. 调对应 MCPRegistry.get(name).execute(params, ctx)
 *   3. 把 tool result (output + artifacts + creditsCharged) 包成 ActionResult
 *
 * 这样做的好处：workflow 用户和聊天 agent 看到的工具能力完全一致。
 */

abstract class MCPBackedAction implements WorkflowAction {
  abstract type: WorkflowNodeType;
  abstract toolName: string;
  abstract description: string;
  abstract paramsSchema: Record<string, any>;

  constructor(@Optional() protected readonly registry?: MCPRegistry) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    ctx.signal?.throwIfAborted();
    if (!this.registry) throw new Error('MCPRegistry unavailable');
    const tool = this.registry.get(this.toolName);
    const r = await tool.execute(params, {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      signal: ctx.signal,
      modelConnectionId: ctx.modelConnectionId,
      modelId: ctx.modelId,
      conversationId: undefined,
      emit: ctx.emit
        ? (e) => {
            // 转发 tool_progress 给 workflow 的 emit
            if ((e as any).type === 'tool_progress') {
              ctx.emit!({
                phase: (e as any).phase,
                ratio: (e as any).ratio,
                detail: (e as any).detail,
              });
            }
          }
        : undefined,
    } as any);
    ctx.signal?.throwIfAborted();
    return {
      outputs: { ...r.output, artifacts: r.artifacts },
      creditsCharged: r.creditsCharged,
      summary: `${this.toolName} ok`,
    };
  }
}

@Injectable()
export class ImageGenerateAction extends MCPBackedAction {
  type = 'image_generate' as const;
  toolName = 'image_generate';
  description = '调用 image_generate MCP 工具生成图片';
  paramsSchema = {
    feature_code: { type: 'string', required: true },
    prompt: { type: 'string' },
    source_asset_id: { type: 'string' },
    count: { type: 'integer' },
  };
}

@Injectable()
export class ListingGenerateAction extends MCPBackedAction {
  type = 'listing_generate' as const;
  toolName = 'listing_generate';
  description = '生成 Amazon Listing';
  paramsSchema = {
    category: { type: 'string', required: true },
    keywords: { type: 'array' },
    marketplace: { type: 'string' },
  };
}

@Injectable()
export class KnowledgeSearchAction extends MCPBackedAction {
  type = 'knowledge_search' as const;
  toolName = 'knowledge_search';
  description = 'RAG 检索';
  paramsSchema = {
    query: { type: 'string', required: true },
    top_k: { type: 'integer' },
    tags: { type: 'array' },
    auto: { type: 'boolean' },
    multi_query: { type: 'boolean' },
  };
}

@Injectable()
export class MemorySaveAction extends MCPBackedAction {
  type = 'memory_save' as const;
  toolName = 'memory_save';
  description = '写跨对话长期记忆';
  paramsSchema = {
    key: { type: 'string', required: true },
    value: { type: 'string', required: true },
    category: { type: 'string' },
  };
}
