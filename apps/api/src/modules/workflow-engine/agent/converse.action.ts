import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { workflowModelContext } from '../model-context';

/**
 * agent_converse —— 单轮对话节点。
 *
 * 此前 WorkflowNodeType union 里声明了 agent_converse 但没有实现(校验报 unknown_type、真跑会崩)。
 *
 * 定位:给定 system 设定 + 当前 message(+可选多轮 history),返回一句助手回复 reply。
 *   - 与 llm_generate 的区别:接受 history 数组(多轮上下文),更像"对话"而非"单 prompt 生成"。
 *   - 与 agent_loop 的区别:不带工具、不做多步自主循环 —— 需要工具自主性请用 agent_loop。
 */
@Injectable()
export class AgentConverseAction implements WorkflowAction {
  type = 'agent_converse' as const;
  description = '单轮对话:给定 system + message(+可选 history),返回助手回复 reply';
  avgDurationSec = 5;
  paramsSchema = {
    message: { type: 'string', required: true, description: '用户本轮消息' },
    system: { type: 'string', required: false, description: 'system 角色设定' },
    history: { type: 'array', required: false, description: '历史消息 [{role:"user"|"assistant", content}]' },
    model: { type: 'string', required: false, description: 'haiku|sonnet|opus,默认 sonnet' },
  };

  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const message = String(params.message ?? '').trim();
    if (!message) throw new Error('agent_converse: message 不能为空');

    const history: Array<{ role?: string; content?: any }> = Array.isArray(params.history) ? params.history : [];
    const transcript = history
      .filter((h) => h && h.content != null)
      .map((h) => `${h.role === 'assistant' ? '助手' : '用户'}: ${String(h.content)}`)
      .join('\n');
    const user = (transcript ? transcript + '\n' : '') + `用户: ${message}`;

    const schema = z.object({ reply: z.string() });
    const r = await this.structured.completeZod({
      model: pickModel(params.model),
      system: String(params.system ?? '你是一个专业、友好的跨境电商运营助手,回复简洁、可执行。'),
      user,
      schema,
      maxRetries: 1,
      reasonTag: 'wf_agent_converse',
      ...workflowModelContext(params, ctx),
    });
    if (!r.ok) throw new Error(`agent_converse 失败: ${r.error}`);
    return { outputs: { reply: r.data.reply, text: r.data.reply }, summary: `回复 ${r.data.reply.length} 字` };
  }
}

function pickModel(m: any): 'haiku' | 'sonnet' | 'opus' {
  const s = String(m ?? 'sonnet');
  return s === 'haiku' || s === 'opus' ? s : 'sonnet';
}
