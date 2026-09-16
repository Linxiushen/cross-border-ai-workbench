import { Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { resolveModel } from '../../../common/llm-model';
import { ModelRouterService } from '../../router/model-router.service';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { GroundingJudgeService } from './grounding-judge.service';

const ReflexionVerdictSchema = z.object({
  pass: z.boolean(),
  score: z.number().int().min(0).max(10),
  issues: z.array(z.string()).max(3),
});

export interface ReflexionVerdict {
  /** true = 答案质量过关，可以发给用户；false = 需要 retry */
  pass: boolean;
  /** 当 pass=false 时的具体问题清单（≤ 3 条），追加给主 agent 做下一轮 */
  issues: string[];
  /** 评分 0-10（用于埋点 / dashboard） */
  score: number;
  /** judge 用的模型 + token */
  model: string;
  inputTokens: number;
  outputTokens: number;
}

const JUDGE_PROMPT = `You are an expert reviewer. Critically evaluate whether the assistant's last reply
adequately answers the user's request.

Output ONLY a single JSON object on one line, no prose:
{"pass": <bool>, "score": <0-10>, "issues": [<string>, ...]}

Rules:
- pass=true ONLY if (a) all explicit asks are addressed, (b) any numbers / claims look sourced from
  actual tool results (not hallucinated), (c) the format matches what was asked (list vs prose, language).
- TASK COMPLETION: if the user asked you to PERFORM an action or produce a deliverable (generate/design an
  image, write/optimize a listing, run research, calculate, build a plan, etc.), pass=false unless the
  deliverable was ACTUALLY produced in the reply (backed by tool results). Merely describing what you WOULD
  do, asking for info you could reasonably infer or default (e.g. marketplace=US, the product from an
  uploaded image), or doing only part of a multi-part task = pass=false. (For pure questions / explanations
  this rule does NOT apply — judge only by whether the question is answered.)
- issues: max 3 short bullet phrases. Empty array if pass=true.
- Be a tough reviewer; tendency to over-approve is the main failure mode. When in doubt: pass=false.
`;

/**
 * Reflexion — agent 答完后内部跑一个 critic（Haiku，便宜）打分。
 *
 * 不过则把 issues 作为隐形 user message 追加 → 主 agent 看到自己的问题清单并修正。
 * 限制 1 次 retry 防止死循环 + 进一步成本爆炸。
 *
 * 参考: Shinn et al. "Reflexion: Language Agents with Verbal Reinforcement Learning" (NeurIPS 2023)
 *        + Anthropic 2026 "Best Practices for Agentic Systems"
 *
 * 工程权衡:
 *   - judge 成本约 1k input + 0.2k output = ~$0.001/turn (Haiku)，比 retry 整个 Opus 主答案便宜两个数量级
 *   - 真正失败的回答得到 1 次免费修正，整体质量显著提升
 *   - JSON 解析容错：模型偶尔包反引号 / 加前缀 → 抠出 {...} 部分
 */
@Injectable()
export class ReflexionService {
  private readonly logger = new Logger(ReflexionService.name);
  private readonly client: Anthropic | null;

  constructor(
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly structured?: StructuredOutputService,
    @Optional() private readonly grounding?: GroundingJudgeService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key }) : null;
  }

  /**
   * Grounding judge —— 单独的一道事实核对检查，专门看 assistant 引用的具体数字 /
   * ASIN 是不是真的出现在某个 tool_result 里。
   *
   * 透传给 GroundingJudgeService（feature-flag REFLEXION_ON_FACTS=true 才生效）。
   * 暴露在 ReflexionService 上让调用方可以走一个统一的"反思入口"。
   */
  async judgeGrounding(input: {
    assistantText: string;
    toolResultsText: string;
    userMessage: string;
  }): Promise<
    | { enabled: true; pass: boolean; score: number; unsupported: string[]; usedLlm: boolean }
    | { enabled: false }
  > {
    if (!this.grounding || !this.grounding.isEnabled()) {
      return { enabled: false };
    }
    if (!this.grounding.shouldJudge(input.assistantText, input.toolResultsText)) {
      return { enabled: true, pass: true, score: 1, unsupported: [], usedLlm: false };
    }
    const r = await this.grounding.judge(input);
    return { enabled: true, ...r };
  }

  /**
   * 评判最近一对 (user, assistant) 是否质量过关。
   * 拿不到 API key / 报错时返回 pass=true（fail-open，不阻塞业务）。
   */
  async judge(input: {
    userMessage: string;
    assistantMessage: string;
    toolsUsed?: string[];
  }): Promise<ReflexionVerdict> {
    const model = resolveModel('claude-haiku-4-5-20251001');
    const userBlock = `<user_request>\n${input.userMessage.slice(0, 4000)}\n</user_request>\n\n` +
      `<assistant_reply>\n${input.assistantMessage.slice(0, 8000)}\n</assistant_reply>` +
      (input.toolsUsed?.length ? `\n\n<tools_used>${input.toolsUsed.join(', ')}</tools_used>` : '');

    // zod-typed structured —— 强约束 + 编译期类型推导
    if (this.structured) {
      const r = await this.structured.completeZod({
        system: JUDGE_PROMPT,
        user: userBlock,
        model: 'haiku',
        reasonTag: 'reflexion_judge',
        schema: ReflexionVerdictSchema,
      });
      if (r.ok) {
        return {
          pass: r.data.pass,
          issues: r.data.issues,
          score: r.data.score,
          model,
          inputTokens: 0,
          outputTokens: 0,
        };
      }
      this.logger.warn(`reflexion structured failed: ${r.error} — failing open`);
      return { pass: true, issues: [], score: 10, model, inputTokens: 0, outputTokens: 0 };
    }

    // Fallback: 旧的 loose JSON parse path
    if (!this.client) {
      return { pass: true, issues: [], score: 10, model: 'none', inputTokens: 0, outputTokens: 0 };
    }
    try {
      const res = await this.client.messages.create({
        model,
        max_tokens: 300,
        system: JUDGE_PROMPT,
        messages: [{ role: 'user', content: userBlock }],
      });
      const text = res.content.find((c) => c.type === 'text')?.text ?? '';
      const parsed = parseJsonLoose(text);

      this.router?.record({
        model,
        inputTokens: res.usage?.input_tokens ?? 0,
        outputTokens: res.usage?.output_tokens ?? 0,
        routerReason: 'reflexion_judge',
      });

      return {
        pass: !!parsed?.pass,
        issues: Array.isArray(parsed?.issues) ? parsed.issues.slice(0, 3).map(String) : [],
        score: typeof parsed?.score === 'number' ? Math.max(0, Math.min(10, parsed.score)) : (parsed?.pass ? 10 : 5),
        model,
        inputTokens: res.usage?.input_tokens ?? 0,
        outputTokens: res.usage?.output_tokens ?? 0,
      };
    } catch (e: any) {
      this.logger.warn(`reflexion judge failed: ${e.message} — failing open`);
      return { pass: true, issues: [], score: 10, model, inputTokens: 0, outputTokens: 0 };
    }
  }

  /** 把 issues 渲染成给主 agent 的"自我反思"提示词 */
  static composeRetryPrompt(issues: string[]): string {
    const bullets = issues.map((s, i) => `${i + 1}. ${s}`).join('\n');
    // 关键: 这条注入消息会触发"静默重答"。必须让模型直接给修正后的最终答案,
    // 不要任何开场白/确认/自述(用户不该看到模型在"自我反省")。
    return (
      `[内部修订指令 · 不要展示给用户]\n${bullets}\n\n` +
      `请据此输出修正后的【最终答案本身】。严格要求:\n` +
      `- 第一句话就是答案内容,不要任何前言。\n` +
      `- 禁止出现"你说得对""我需要重做""让我重新整理""我会修正"之类的自述或致歉。\n` +
      `- 若要给出正确且完整的答案/成果还需要先调用工具(如联网搜索、生成图、跑某个分析),就直接调用工具(工具调用不算前言),完成后再输出最终答案。\n` +
      `- 不要复述上面的问题清单,也不要解释你改了什么。直接给完整的最终答案。`
    );
  }
}

/** 容错 JSON：抠出第一个 {...} 块再 parse，处理 ```json 包裹和前后噪声 */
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
