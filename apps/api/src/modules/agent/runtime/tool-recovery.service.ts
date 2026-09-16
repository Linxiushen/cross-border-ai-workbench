import { Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { resolveModel } from '../../../common/llm-model';
import { MCPTool } from '../../../mcp/mcp.types';
import { ModelRouterService } from '../../router/model-router.service';
import { StructuredOutputService } from '../../structured/structured-output.service';

const RecoverySchema = z.object({
  fixable: z.boolean(),
  fixed_input: z.record(z.string(), z.any()).optional(),
  rationale: z.string().optional(),
});

export interface RecoveryResult {
  recovered: boolean;
  /** 修正后的 input（仅当 recovered=true） */
  fixedInput?: any;
  rationale?: string;
  /** judge / fix 消耗的 token */
  inputTokens: number;
  outputTokens: number;
}

const RECOVERY_PROMPT = `You are a JSON repair assistant for an AI agent. The agent tried to call a tool with some args
but the tool returned an error. Your job: figure out what's wrong with the args and produce a fixed
version, OR say it's unfixable.

Output ONLY one JSON object, no prose:
{
  "fixable": <bool>,
  "fixed_input": <object>,
  "rationale": "<one short sentence>"
}

Rules:
- "fixed_input" must conform to the tool's input_schema (especially required fields and enum values).
- If the error suggests the user's intent isn't recoverable (e.g. tool wants an ASIN but agent gave URL),
  return fixable=false.
- Common fixes: add missing required field with a sensible default, coerce types (number↔string),
  map synonyms to enum values, trim whitespace.
- DO NOT invent data (no hallucinated ASINs, URLs, asset IDs).`;

/**
 * Tool error self-recovery —— 工具报错时让 Haiku 看 error + schema 试着修复 args 再 retry 1 次.
 *
 * 触发条件:
 *   - 工具 execute 抛 Error 或返回 is_error
 *   - 上次没 recovery 过 (1 次预算)
 *
 * 修复成功 → 用新 input 再 execute；失败 → 把原 error 透传 LLM
 *
 * 工程权衡:
 *   - Haiku judge ~$0.001/次，比让主 Opus 自己重试整个 tool 调用便宜
 *   - 严格 1 retry：避免 fix→fail→fix→fail 循环
 *   - 防 hallucination：明确告诉 model 不要造假 ID
 *   - 当 schema 信息缺失时 fail-open 不阻塞业务（直接返回 recovered=false）
 */
@Injectable()
export class ToolRecoveryService {
  private readonly logger = new Logger(ToolRecoveryService.name);
  private readonly client: Anthropic | null;
  private stats = { attempts: 0, recovered: 0 };

  constructor(
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly structured?: StructuredOutputService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key }) : null;
  }

  async attemptRecovery(input: {
    tool: MCPTool;
    originalInput: any;
    errorMessage: string;
  }): Promise<RecoveryResult> {
    if (!this.client && !this.structured) return { recovered: false, inputTokens: 0, outputTokens: 0 };
    this.stats.attempts++;
    const def = input.tool.definition;
    const userBlock =
      `<tool>${def.name}</tool>\n` +
      `<description>${def.description}</description>\n` +
      `<input_schema>${JSON.stringify(def.input_schema)}</input_schema>\n` +
      `<original_input>${JSON.stringify(input.originalInput)}</original_input>\n` +
      `<error>${input.errorMessage.slice(0, 500)}</error>`;

    // 优先 structured —— fixed_input 是动态 object，用 additionalProperties:true 灵活 schema
    if (this.structured) {
      const r = await this.structured.completeZod({
        system: RECOVERY_PROMPT,
        user: userBlock,
        model: 'haiku',
        reasonTag: 'tool_recovery',
        schema: RecoverySchema,
      });
      if (r.ok) {
        if (r.data.fixable && r.data.fixed_input && typeof r.data.fixed_input === 'object') {
          this.stats.recovered++;
          return { recovered: true, fixedInput: r.data.fixed_input, rationale: r.data.rationale, inputTokens: 0, outputTokens: 0 };
        }
        return { recovered: false, rationale: r.data.rationale, inputTokens: 0, outputTokens: 0 };
      }
      this.logger.warn(`structured recovery failed: ${r.error} — falling back to loose JSON`);
    }

    // Fallback: 旧 loose JSON path
    if (!this.client) return { recovered: false, inputTokens: 0, outputTokens: 0 };
    const model = resolveModel('claude-haiku-4-5-20251001');
    try {
      const res = await this.client.messages.create({
        model,
        max_tokens: 400,
        system: RECOVERY_PROMPT,
        messages: [{ role: 'user', content: userBlock }],
      });
      const text = res.content.find((c) => c.type === 'text')?.text ?? '';
      const parsed = parseJsonLoose(text);
      this.router?.record({
        model,
        inputTokens: res.usage?.input_tokens ?? 0,
        outputTokens: res.usage?.output_tokens ?? 0,
        routerReason: 'tool_recovery_fallback',
      });
      if (parsed?.fixable && parsed.fixed_input && typeof parsed.fixed_input === 'object') {
        this.stats.recovered++;
        return {
          recovered: true,
          fixedInput: parsed.fixed_input,
          rationale: parsed.rationale ?? undefined,
          inputTokens: res.usage?.input_tokens ?? 0,
          outputTokens: res.usage?.output_tokens ?? 0,
        };
      }
      return {
        recovered: false,
        rationale: parsed?.rationale,
        inputTokens: res.usage?.input_tokens ?? 0,
        outputTokens: res.usage?.output_tokens ?? 0,
      };
    } catch (e: any) {
      this.logger.warn(`recovery failed: ${e.message}`);
      return { recovered: false, inputTokens: 0, outputTokens: 0 };
    }
  }

  getStats() {
    return { ...this.stats };
  }
}

function parseJsonLoose(text: string): any | null {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
