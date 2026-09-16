import { Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { resolveModel } from '../../../common/llm-model';
import { MCPRegistry } from '../../../mcp/mcp.registry';
import { ModelRouterService } from '../../router/model-router.service';
import { StructuredOutputService } from '../../structured/structured-output.service';

const PlanSchema = z.object({
  rationale: z.string(),
  estimated_total_credits: z.number().int().optional(),
  steps: z.array(z.object({
    id: z.string(),
    tool: z.string(),
    intent: z.string(),
    depends_on: z.array(z.string()).optional(),
    input_hint: z.record(z.string(), z.any()).optional(),
  })),
});

export interface PlanStep {
  id: string;
  tool: string;
  /** 自然语言意图（便于 UI 显示） */
  intent: string;
  /** 依赖的其他 step.id */
  dependsOn?: string[];
  /** 给 executor 的 input hint（最终 input 仍由 Claude 在 stream 里产出） */
  inputHint?: any;
}

export interface Plan {
  steps: PlanStep[];
  estimatedTotalCredits: number;
  rationale: string;
  /** judge / plan token */
  inputTokens: number;
  outputTokens: number;
}

const PLAN_THRESHOLD_CHARS = 80; // 短问句不规划；只对复杂请求触发
const PLAN_MAX_STEPS = 8;
const PLAN_MODEL = resolveModel('claude-sonnet-4-6');

/**
 * Plan-then-Execute
 *
 * 复杂请求（"做一套完整的商品上架"）让 Sonnet 先 *显式规划*：
 * 1) 哪些 tool 要调，2) 它们的依赖关系，3) 哪些可并行
 *
 * 然后 executor 把 plan 推到前端做 DAG 可视化，主 LLM loop 拿到 plan 后倾向按计划走（而不是
 * 随机试探），减少绕路 + 卡死。这是 LangGraph / OpenAI Swarm 流派的核心模式之一。
 *
 * 触发条件:
 *   - 用户消息 ≥ PLAN_THRESHOLD_CHARS 字符（短问题不规划，避免规划开销超过任务本身）
 *   - 第一轮（step=0）才规划，后续 tool_use loop 不重复
 *
 * 不强制执行: plan 只作为 hint 注入 system prompt，Claude 仍然可以脱离 plan 临时改主意
 * （现实中 plan 看到 tool result 后经常需要调整）。
 *
 * Fail-open: 规划失败、JSON 解析失败 → 返回 null，runtime 退化到无 plan 直接 stream（旧行为）。
 */
@Injectable()
export class PlannerService {
  private readonly logger = new Logger(PlannerService.name);
  private readonly client: Anthropic | null;
  private stats = { attempts: 0, plans: 0, fallbacks: 0 };

  constructor(
    @Optional() private readonly registry?: MCPRegistry,
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly structured?: StructuredOutputService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key }) : null;
  }

  shouldPlan(userText: string): boolean {
    if (!this.client || !userText) return false;
    if (userText.length < PLAN_THRESHOLD_CHARS) return false;
    // 简单 heuristic: 含多步/复合电商目标关键字才规划（命中则注入 DAG，强化主 agent 连续多工具执行）
    return /完整|一条龙|全流程|端到端|step by step|launch.*and|和.*一起|顺便|然后|接着|多个|批量|all of|上架|全套|一整套|从.{0,10}到.{0,14}|选品.*(listing|文案|图)|listing.*(主图|文案|优化)|做个完整|整体方案|打包|帮我.*(并|再|顺便)/i.test(userText);
  }

  async makePlan(userText: string): Promise<Plan | null> {
    if (!this.client || !this.registry) return null;
    this.stats.attempts++;

    const toolCatalog = this.registry.list().map((d) => ({
      name: d.name,
      description: d.description.slice(0, 200),
      credits: d.estimateCredits ? '(varies)' : 'low',
    }));

    const systemPrompt = `You are a workflow planner for a cross-border ecommerce AI agent. Given the user's
request and the available tools, output a structured plan as JSON. The agent will execute the plan,
parallel where dependencies allow.

Available tools (you may use any subset):
${toolCatalog.map((t) => `  - ${t.name}: ${t.description}`).join('\n')}

Output ONLY one JSON object on one line:
{
  "rationale": "<one short sentence>",
  "estimated_total_credits": <integer>,
  "steps": [
    { "id": "s1", "tool": "<tool_name>", "intent": "<short imperative>", "depends_on": [], "input_hint": {} }
  ]
}

Rules:
- ≤ ${PLAN_MAX_STEPS} steps. If task is simple, return 1 step or even empty steps array.
- "depends_on" lists step ids that must finish first. Empty array = can start immediately, parallel-friendly.
- "input_hint" is OPTIONAL guidance (executor will reconstruct actual input from user intent + prior step results).
- Prefer parallel structure: if 3 things can run independently, give them all depends_on=[] not chained.
- NEVER hallucinate tool names. Only use names from the catalog above.`;

    try {
      // 优先走 StructuredOutputService —— schema-valid JSON 强约束
      let parsed: any = null;
      let res: Anthropic.Messages.Message | null = null;
      if (this.structured) {
        const r = await this.structured.completeZod({
          system: systemPrompt,
          user: userText.slice(0, 4000),
          model: 'sonnet',
          reasonTag: 'planner',
          schema: PlanSchema,
        });
        if (r.ok) parsed = r.data;
      }
      if (!parsed) {
        // Fallback: 旧 loose JSON path
        res = await this.client.messages.create({
          model: PLAN_MODEL,
          max_tokens: 600,
          system: systemPrompt,
          messages: [{ role: 'user', content: userText.slice(0, 4000) }],
        });
        const text = res.content.find((c) => c.type === 'text')?.text ?? '';
        parsed = parseJsonLoose(text);
        this.router?.record({
          model: PLAN_MODEL,
          inputTokens: res.usage?.input_tokens ?? 0,
          outputTokens: res.usage?.output_tokens ?? 0,
          routerReason: 'planner_fallback',
        });
      }

      if (!parsed?.steps || !Array.isArray(parsed.steps)) {
        this.stats.fallbacks++;
        return null;
      }

      // 验证 + sanitize
      const validToolNames = new Set(toolCatalog.map((t) => t.name));
      const cleanSteps: PlanStep[] = [];
      for (const s of parsed.steps.slice(0, PLAN_MAX_STEPS)) {
        if (!s?.tool || !validToolNames.has(s.tool)) {
          this.logger.warn(`planner: skipped step with unknown tool '${s?.tool}'`);
          continue;
        }
        cleanSteps.push({
          id: String(s.id ?? `s${cleanSteps.length + 1}`),
          tool: s.tool,
          intent: String(s.intent ?? s.tool),
          dependsOn: Array.isArray(s.depends_on) ? s.depends_on.map(String) : [],
          inputHint: s.input_hint && typeof s.input_hint === 'object' ? s.input_hint : undefined,
        });
      }

      // 验证 dependsOn 引用的都是先于自己的 step
      const validIds = new Set(cleanSteps.map((s) => s.id));
      for (const s of cleanSteps) {
        s.dependsOn = (s.dependsOn ?? []).filter((d) => validIds.has(d));
      }

      if (cleanSteps.length === 0) {
        this.stats.fallbacks++;
        return null;
      }

      this.stats.plans++;
      return {
        steps: cleanSteps,
        estimatedTotalCredits: Number(parsed.estimated_total_credits) || 0,
        rationale: String(parsed.rationale ?? ''),
        // structured path 已经 router.record 过；fallback path 也 record 过 —— 这里仅返显示用
        inputTokens: res?.usage?.input_tokens ?? 0,
        outputTokens: res?.usage?.output_tokens ?? 0,
      };
    } catch (e: any) {
      this.logger.warn(`makePlan failed: ${e.message}`);
      this.stats.fallbacks++;
      return null;
    }
  }

  /** 渲染为 system prompt 注入片段，告诉主 LLM 它已经有一个计划 */
  static renderForSystemPrompt(plan: Plan): string {
    const lines = plan.steps.map((s) => {
      const dep = (s.dependsOn ?? []).length ? ` ⟵ ${s.dependsOn!.join(',')}` : ' (start)';
      return `  ${s.id}: ${s.tool} — ${s.intent}${dep}`;
    });
    return (
      '\n\n[Plan — produced by planner; you SHOULD follow this DAG but may deviate if a tool result changes the picture]\n' +
      `Rationale: ${plan.rationale}\n` +
      `Steps:\n${lines.join('\n')}\n` +
      `Estimated credits: ${plan.estimatedTotalCredits}`
    );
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
