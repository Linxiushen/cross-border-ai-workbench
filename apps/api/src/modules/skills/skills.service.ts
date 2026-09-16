import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { MCPRegistry } from '../../mcp/mcp.registry';
import { BillingService } from '../billing/billing.service';
import { getSkill, listSkills, toPublicSkill } from './skill-catalog';

const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL ?? process.env.LLM_MODEL_OVERRIDE ?? 'claude-sonnet-4-6';
const MAX_STEPS = 6;

export interface SkillRunResult {
  ran: boolean;
  reserved?: boolean;
  message?: string;
  output?: string;
  model?: string;
  toolCalls?: number;
  durationMs?: number;
  creditsCharged?: number;
}

/**
 * SkillsService —— Skills 库的列表/详情 + 运行。
 * 运行复用 subagent 同款有界 agent 回合：skill.instructions 作 system、用户输入作 user，
 * 可调白名单内的 MCP 工具；Anthropic SDK 经 ANTHROPIC_BASE_URL 自动走 Qwen 网关。
 */
@Injectable()
export class SkillsService {
  private readonly logger = new Logger(SkillsService.name);
  private readonly anthropic: Anthropic | null;

  constructor(
    @Optional() private readonly registry?: MCPRegistry,
    @Optional() private readonly billing?: BillingService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.anthropic = key ? new Anthropic({ apiKey: key }) : null;
  }

  list() {
    return listSkills().map(toPublicSkill);
  }

  get(key: string) {
    const s = getSkill(key);
    if (!s) throw new NotFoundException('skill not found');
    return toPublicSkill(s);
  }

  async run(tenantId: string, userId: string, key: string, input: string): Promise<SkillRunResult> {
    const skill = getSkill(key);
    if (!skill) throw new NotFoundException('skill not found');

    // 预留槽位 / 未配置内容 —— 明确返回，不臆造。
    if (skill.status !== 'active' || !skill.instructions.trim()) {
      return { ran: false, reserved: true, message: `技能「${skill.name}」尚未配置内容（预留位）。` };
    }
    if (!this.anthropic || process.env.AGENT_RUNTIME !== 'anthropic') {
      return { ran: false, message: '运行环境未接入 LLM（AGENT_RUNTIME/ANTHROPIC_API_KEY）。' };
    }

    const t0 = Date.now();
    const model = skill.model || DEFAULT_MODEL;
    const allowed = skill.tools ?? [];
    const tools =
      allowed.length && this.registry
        ? (this.registry.toAnthropicTools() as any[]).filter((t) => allowed.includes(t.name))
        : [];

    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: input?.trim() || '（无额外输入，按技能默认行为执行）' }];
    let toolCalls = 0;
    let finalText = '';

    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await this.anthropic.messages.create({
          model,
          max_tokens: 4096,
          system: [{ type: 'text', text: skill.instructions, cache_control: { type: 'ephemeral' } }] as any,
          tools: tools.length ? (tools as any) : undefined,
          messages,
        });
        messages.push({ role: 'assistant', content: res.content });

        if (res.stop_reason !== 'tool_use') {
          finalText = res.content
            .filter((b): b is Anthropic.TextBlock => b.type === 'text')
            .map((b) => b.text)
            .join('\n');
          break;
        }

        const toolBlocks = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
        const results: Anthropic.ToolResultBlockParam[] = await Promise.all(
          toolBlocks.map(async (b) => {
            toolCalls++;
            try {
              const r = await this.registry!.get(b.name).execute(b.input, { tenantId, userId });
              return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(r.output).slice(0, 8000) };
            } catch (e: any) {
              return { type: 'tool_result', tool_use_id: b.id, content: `Error: ${e?.message ?? e}`, is_error: true };
            }
          }),
        );
        messages.push({ role: 'user', content: results });
      }
    } catch (e: any) {
      this.logger.error(`skill run failed key=${key}: ${e?.message ?? e}`);
      return { ran: false, message: `运行失败: ${String(e?.message ?? e).slice(0, 200)}` };
    }

    const durationMs = Date.now() - t0;
    const credits = skill.estCredits ?? 10 + toolCalls * 5;
    if (this.billing) {
      try {
        await this.billing.chargeUsage({ tenantId, userId, credits, refType: 'skill', refId: key, metadata: { toolCalls, model } });
      } catch (e: any) {
        this.logger.warn(`skill billing failed key=${key}: ${e?.message ?? e}`);
      }
    }
    this.logger.log(`skill run key=${key} tools=${toolCalls} ${durationMs}ms`);
    return { ran: true, output: finalText || '(无文本输出)', model, toolCalls, durationMs, creditsCharged: credits };
  }
}
