import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';

/**
 * Agentic LLM 节点 —— 把 LLM 能力做成可编排的 DAG 节点,复用 StructuredOutputService
 * (强约束 JSON 输出 + zod 校验 + 自动重试)。
 *
 * 这些是工作流"智能化"的核心:分类 / 抽取 / 打分 / 审查 / 摘要 / 生成。
 * 未配置 LLM (无 key) 时节点会失败并给出清晰错误,而不是静默返回垃圾。
 *
 * 注: StructuredOutputService 已接 Qwen(DashScope 的 Anthropic 兼容端点),这些节点开箱即真实可用。
 */

function pickModel(p: any): 'haiku' | 'sonnet' | 'opus' {
  const m = String(p?.model ?? 'sonnet');
  return m === 'haiku' || m === 'opus' ? m : 'sonnet';
}

@Injectable()
export class LlmClassifyAction implements WorkflowAction {
  type = 'llm_classify' as const;
  description = 'LLM 分类:把 text 归入 categories 之一,返回 {category, confidence, reason}';
  avgDurationSec = 3;
  paramsSchema = {
    text: { type: 'string', required: true, description: '待分类文本' },
    categories: { type: 'array', required: true, description: '候选类别,例 ["正面","负面","中性"]' },
    instruction: { type: 'string', required: false, description: '额外分类说明' },
  };
  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const categories: string[] = (Array.isArray(params.categories) ? params.categories : []).map(String);
    if (categories.length === 0) throw new Error('llm_classify: categories 不能为空');
    const schema = z.object({
      category: z.string(),
      confidence: z.number().min(0).max(1),
      reason: z.string(),
    });
    const r = await this.structured.completeZod({
      model: pickModel(params),
      system: `你是一个精确的文本分类器。只能从给定类别中选一个。${params.instruction ? '附加说明:' + params.instruction : ''}`,
      user: `类别: ${categories.join(' / ')}\n\n文本:\n"""${String(params.text ?? '')}"""\n\n返回最匹配的类别、置信度(0~1)与简短理由。`,
      schema,
      reasonTag: 'wf_llm_classify',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    });
    if (!r.ok) throw new Error(`llm_classify 失败: ${r.error}`);
    // 规整:若模型返回的类别不在列表里,取最接近(包含)或第一个
    let category = r.data.category;
    if (!categories.includes(category)) {
      category = categories.find((c) => category.includes(c) || c.includes(category)) ?? categories[0];
    }
    return { outputs: { category, confidence: r.data.confidence, reason: r.data.reason }, summary: `→ ${category} (${r.data.confidence})` };
  }
}

@Injectable()
export class LlmExtractAction implements WorkflowAction {
  type = 'llm_extract' as const;
  description = 'LLM 抽取:按 fields 规格从 text 抽出结构化数据';
  avgDurationSec = 4;
  paramsSchema = {
    text: { type: 'string', required: true, description: '源文本' },
    fields: { type: 'array', required: true, description: '[{name, description}] 要抽取的字段' },
  };
  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const fields: Array<{ name: string; description?: string }> = Array.isArray(params.fields) ? params.fields : [];
    if (fields.length === 0) throw new Error('llm_extract: fields 不能为空');
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const f of fields) shape[f.name] = z.string().nullable();
    const schema = z.object(shape);
    const fieldDoc = fields.map((f) => `- ${f.name}${f.description ? ': ' + f.description : ''}`).join('\n');
    const r = await this.structured.completeZod({
      model: pickModel(params),
      system: '你是一个信息抽取器。从文本中抽取要求的字段;找不到的字段返回 null。',
      user: `要抽取的字段:\n${fieldDoc}\n\n文本:\n"""${String(params.text ?? '')}"""`,
      schema,
      reasonTag: 'wf_llm_extract',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    });
    if (!r.ok) throw new Error(`llm_extract 失败: ${r.error}`);
    return { outputs: { fields: r.data, ...r.data }, summary: `抽取 ${fields.length} 字段` };
  }
}

@Injectable()
export class LlmScoreAction implements WorkflowAction {
  type = 'llm_score' as const;
  description = 'LLM 打分:按 rubric 给 text 打 0..1 分,返回 {score, reason}';
  avgDurationSec = 3;
  paramsSchema = {
    text: { type: 'string', required: true, description: '待评分内容' },
    rubric: { type: 'string', required: true, description: '评分标准' },
  };
  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const schema = z.object({ score: z.number().min(0).max(1), reason: z.string() });
    const r = await this.structured.completeZod({
      model: pickModel(params),
      system: '你是一个严格的评审。按给定 rubric 给 0~1 分(1=完全符合)。',
      user: `评分标准:\n${String(params.rubric ?? '')}\n\n内容:\n"""${String(params.text ?? '')}"""`,
      schema,
      reasonTag: 'wf_llm_score',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    });
    if (!r.ok) throw new Error(`llm_score 失败: ${r.error}`);
    return { outputs: { score: r.data.score, reason: r.data.reason }, summary: `score ${r.data.score}` };
  }
}

@Injectable()
export class LlmGenerateAction implements WorkflowAction {
  type = 'llm_generate' as const;
  description = 'LLM 自由生成:给 system + prompt,返回 {text}';
  avgDurationSec = 5;
  paramsSchema = {
    prompt: { type: 'string', required: true, description: '用户提示' },
    system: { type: 'string', required: false, description: 'system 角色设定' },
  };
  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const schema = z.object({ text: z.string() });
    const r = await this.structured.completeZod({
      model: pickModel(params),
      system: String(params.system ?? '你是一个跨境电商运营助手,输出简洁、可执行。'),
      user: String(params.prompt ?? ''),
      schema,
      maxRetries: 1,
      reasonTag: 'wf_llm_generate',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    });
    if (!r.ok) throw new Error(`llm_generate 失败: ${r.error}`);
    return { outputs: { text: r.data.text }, summary: `生成 ${r.data.text.length} 字` };
  }
}

@Injectable()
export class CriticAction implements WorkflowAction {
  type = 'critic' as const;
  description = 'LLM-as-judge 审查:对 content 按 rubric 评审,返回 {pass, score(0-10), issues[]}';
  avgDurationSec = 4;
  paramsSchema = {
    content: { type: 'string', required: true, description: '被审查内容' },
    rubric: { type: 'string', required: false, description: '审查标准(默认:合规+质量+准确)' },
    passThreshold: { type: 'number', required: false, description: 'pass 阈值(0-10),默认 7' },
  };
  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const threshold = Number(params.passThreshold ?? 7);
    const schema = z.object({ score: z.number().min(0).max(10), issues: z.array(z.string()) });
    const r = await this.structured.completeZod({
      model: pickModel({ model: params.model ?? 'sonnet' }),
      system: '你是一个严格的内容审查员(critic)。指出问题、给 0~10 总分。',
      user: `审查标准: ${String(params.rubric ?? '合规性、专业质量、事实准确')}\n\n内容:\n"""${String(params.content ?? '')}"""`,
      schema,
      reasonTag: 'wf_critic',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    });
    if (!r.ok) throw new Error(`critic 失败: ${r.error}`);
    const pass = r.data.score >= threshold;
    return {
      outputs: { pass, score: r.data.score, issues: r.data.issues, branch: pass ? 'pass' : 'fail' },
      summary: `critic ${r.data.score}/10 → ${pass ? 'pass' : 'fail'}`,
    };
  }
}

@Injectable()
export class SummarizeAction implements WorkflowAction {
  type = 'summarize' as const;
  description = 'LLM 摘要:把 text 压成 ≤ maxWords 字的要点';
  avgDurationSec = 3;
  paramsSchema = {
    text: { type: 'string', required: true, description: '原文' },
    maxWords: { type: 'number', required: false, description: '目标字数上限,默认 120' },
  };
  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const maxWords = Number(params.maxWords ?? 120);
    const schema = z.object({ summary: z.string() });
    const r = await this.structured.completeZod({
      model: pickModel(params),
      system: `你是一个摘要器。用不超过 ${maxWords} 字提炼要点,保留关键数字与结论。`,
      user: `原文:\n"""${String(params.text ?? '')}"""`,
      schema,
      reasonTag: 'wf_summarize',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    });
    if (!r.ok) throw new Error(`summarize 失败: ${r.error}`);
    return { outputs: { summary: r.data.summary }, summary: `摘要 ${r.data.summary.length} 字` };
  }
}
