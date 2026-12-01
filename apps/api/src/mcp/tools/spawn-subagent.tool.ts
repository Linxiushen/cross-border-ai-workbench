import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { SubagentService, SubagentKind, KIND_LABELS, SUBAGENT_KINDS, SUBAGENT_CATALOG } from './subagent.service';

const KIND_LABEL = KIND_LABELS;

/** 按分组渲染 roster（自维护：新增子助手自动出现在描述里） */
const ROSTER_DESC = (() => {
  const byGroup: Record<string, string[]> = {};
  for (const k of SUBAGENT_KINDS) {
    const c = SUBAGENT_CATALOG[k];
    (byGroup[c.group] ??= []).push(`${k}（${c.label}）— ${c.blurb}`);
  }
  return Object.entries(byGroup)
    .map(([g, items]) => `\n· 【${g}】\n  - ${items.join('\n  - ')}`)
    .join('');
})();

@Injectable()
export class SpawnSubagentTool implements MCPTool {
  constructor(private readonly subagent: SubagentService) {}

  readonly definition: MCPToolDefinition = {
    name: 'spawn_subagent',
    description:
      `召唤一个专长子助手独立完成一个子任务（有自己的独立上下文窗口与白名单工具集，结果汇总回主对话，不污染主上下文）。子助手会联网取真实数据并遵守数据诚实约束（按 provenance 区分真实/合成）。` +
      `共 ${SUBAGENT_KINDS.length} 类跨境电商专家（覆盖调研选品/文案视觉/广告增长/利润供应链/客户口碑/合规风控/经营分析）。按子任务挑最匹配的 kind：` +
      ROSTER_DESC +
      `\n推荐对长任务（大批量评论/反馈分析、多步调研、整条工作流、专项诊断）使用 subagent 节省主对话上下文；一个复合目标可拆给多个不同 kind 的子助手并行。`,
    avgDurationSec: 6,
    preferredTier: 'opus',
    complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: SUBAGENT_KINDS,
          description: '子助手类型（从上述 roster 里选最匹配子任务的那个）',
        },
        task: { type: 'string', description: '清晰的任务描述，给子助手看的' },
      },
      required: ['kind', 'task'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const r = await this.subagent.spawn({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      kind: input.kind,
      task: input.task,
      parentConversationId: ctx.conversationId,
      agentRunId: ctx.agentRunId,
      assertRunActive: ctx.assertRunActive,
      signal: ctx.signal,
    });

    return {
      output: {
        kind: input.kind,
        kind_label: KIND_LABEL[input.kind as SubagentKind],
        result: r.result,
        tool_calls_used: r.toolCallCount,
        duration_ms: r.durationMs,
        model: r.model,
      },
      artifacts: [
        {
          kind: 'subagent_result' as any,
          data: {
            kind: input.kind,
            kindLabel: KIND_LABEL[input.kind as SubagentKind],
            task: input.task,
            result: r.result,
            toolCallCount: r.toolCallCount,
            durationMs: r.durationMs,
            model: r.model,
          },
        } as any,
      ],
      creditsCharged: 10 + r.toolCallCount * 5,
      // 子助手答案由 LLM 综合若干 provenance 各异的子工具结果（synthetic/estimated/real 混合）而成。
      // 不声明 provenance 会被上层 dispatcher/runtime 默认当作 'real'，把合成数洗成真实情报——
      // 这里保守标 'mixed'，并提示引用时以子工具自身 provenance 为准。
      provenance: {
        source: 'mixed',
        confidence: 0.5,
        note: '子助手综合答案：内部混合了真实/估算/合成来源的子工具结果，引用具体数字请以子工具自身 provenance 为准，勿将本封装整体当作 real。',
      },
    };
  }
}
