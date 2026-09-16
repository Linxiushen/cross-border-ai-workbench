import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { ScratchpadService } from '../../modules/agent/runtime/scratchpad.service';

@Injectable()
export class ScratchpadWriteTool implements MCPTool {
  constructor(private readonly scratchpad: ScratchpadService) {}

  readonly definition: MCPToolDefinition = {
    name: 'scratchpad_write',
    description:
      '在当前对话的工作记忆里写一条临时笔记（仅本对话有效，对话结束消失）。' +
      '用于记录："已尝试 X 失败"、"用户偏好这个变体"、"当前任务分了三步，正在做第二步" 等中间状态。' +
      '不要用来存品牌名/市场偏好等长期信息（用 memory_save）。',
    avgDurationSec: 0.05,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: '要记的笔记（≤500 字）' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选标签，方便后续按 tag 过滤' },
      },
      required: ['note'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const note = typeof input?.note === 'string' ? input.note : '';
    if (!note.trim()) {
      return { output: { saved: false, reason: 'note is empty or not a string' }, creditsCharged: 0 };
    }
    const tags = Array.isArray(input?.tags)
      ? input.tags.filter((t: unknown): t is string => typeof t === 'string')
      : undefined;
    const r = await this.scratchpad.write(ctx.conversationId ?? '', note, tags);
    return {
      output: { saved: true, totalEntries: r.entries },
      artifacts: [{ kind: 'text' as const, text: `📝 已记: ${note.slice(0, 80)}${note.length > 80 ? '...' : ''}` }],
      creditsCharged: 0,
    };
  }
}

@Injectable()
export class ScratchpadReadTool implements MCPTool {
  constructor(private readonly scratchpad: ScratchpadService) {}

  readonly definition: MCPToolDefinition = {
    name: 'scratchpad_read',
    description: '读取本对话工作记忆。runtime 已自动把内容塞进 system prompt，但需要主动查询/按 tag 过滤时也可以调。',
    avgDurationSec: 0.05,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: '可选：仅返回带此 tag 的条目' },
      },
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const entries = await this.scratchpad.read(ctx.conversationId ?? '', input.tag);
    return {
      output: {
        count: entries.length,
        entries: entries.map((e) => ({
          ts: new Date(e.ts).toISOString(),
          note: e.note,
          tags: e.tags ?? [],
        })),
      },
      creditsCharged: 0,
    };
  }
}
