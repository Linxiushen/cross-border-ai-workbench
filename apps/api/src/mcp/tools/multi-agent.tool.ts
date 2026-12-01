import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { SubagentService, SubagentKind, SUBAGENT_KINDS, KIND_LABELS } from './subagent.service';
import { assertAgentRunActive } from '../../modules/agent/runtime/agent-runtime.interface';
import { StructuredOutputService } from '../../modules/structured/structured-output.service';

/**
 * multi_agent_panel —— 真·多智能体编排（orchestrator → 专家独立产出 → 辩论 → 裁判合并）。
 *
 * 与 spawn_subagent(单个专家) 的区别：这是一个**委员会**。一个决策问题，召集多位真实专家子助手
 * （各有独立上下文 + 专属工具），让他们：
 *   round 1：各自独立给判断 + 依据 + 风险（互相看不到，避免从众）；
 *   round 2（可选 debate）：每人看到其他专家的意见后，指出认同/反对并修正最终结论（多智能体博弈）；
 *   裁判：一个 judge（StructuredOutput）综合 → 提炼共识 / 如实列分歧 / **保留少数派 dissent** /
 *         给裁决 + 置信度 + 下一步。
 *
 * 这是 multi-agent 的核心范式（orchestrator-worker + debate + judge），也把多视角"推理过程"显式
 * surfacing 出来（每位专家的论据 + 裁判的合并理由都在输出里）。
 * 诚实(provenance=mixed)：裁判只综合专家真实说过的内容，不编造；专家内部各子工具的 provenance 各异。
 */

const JUDGE_SYSTEM =
  '你是一个多专家决策委员会的主持裁判。你会收到一个决策问题 + 多位专家(各有专业视角)的最终意见。职责：' +
  '① 提炼共识(consensus)；② **如实列出分歧点与各方立场(disagreements)，绝不抹平分歧**；' +
  '③ 保留有价值的少数派/反对意见(dissent，不能被多数掩盖)；④ 给出综合裁决(recommendation)与 0-1 置信度(confidence)；' +
  '⑤ 给出据此的下一步(nextSteps)。诚实：不编造专家没说过的内容；数字只引用专家给出的；若专家整体依据不足，' +
  '在 rationale 里点明并相应降低 confidence。用中文。';

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    recommendation: { type: 'string', description: '最终裁决/建议(一句话明确结论，如 GO/NO-GO/先小批量测试)' },
    confidence: { type: 'number', description: '0-1 置信度；专家依据越足、越一致越高' },
    consensus: { type: 'array', items: { type: 'string' }, description: '专家们一致同意的点' },
    disagreements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          point: { type: 'string', description: '分歧议题' },
          positions: { type: 'string', description: '各方立场简述(谁支持什么)' },
        },
        required: ['point', 'positions'],
      },
      description: '分歧点及各方立场(如实保留)',
    },
    dissent: { type: 'array', items: { type: 'string' }, description: '值得保留的少数派/反对意见' },
    rationale: { type: 'string', description: '做出该裁决的综合理由' },
    nextSteps: { type: 'array', items: { type: 'string' }, description: '据裁决的下一步行动(按优先级)' },
  },
  required: ['recommendation', 'confidence', 'consensus', 'disagreements', 'rationale'],
} as const;

/** 默认决策委员会(选品/上新 go-no-go 场景)——都是真实存在的专家 kind。 */
const DEFAULT_COMMITTEE: SubagentKind[] = ['validation_analyst', 'profit_analyst', 'compliance_officer', 'brand_strategist'];

@Injectable()
export class MultiAgentPanelTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'multi_agent_panel',
    description:
      '召开一个【多专家决策委员会】对一个需要权衡/拍板的问题做多智能体评估(orchestrator→多位专家子助手独立产出→可选辩论→裁判合并)。' +
      '适用：到底要不要做某产品/某决策、多方权衡、众说纷纭拿不定主意、需要"集体评审 + 保留分歧"。' +
      '会输出：每位专家的判断 + 提炼出的共识 / 如实保留的分歧与少数派意见 / 综合裁决 + 置信度 + 下一步。' +
      '可指定 panel(专家 kind 列表，默认选品决策委员会：validation_analyst/profit_analyst/compliance_officer/brand_strategist)；' +
      'rounds=2 时多跑一轮"看到彼此意见后修正"的辩论。比单个 spawn_subagent 更适合有取舍的决策。',
    avgDurationSec: 40,
    preferredTier: 'opus',
    complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要委员会评估/拍板的决策问题(把已知数据也写进来)' },
        panel: {
          type: 'array',
          items: { type: 'string', enum: SUBAGENT_KINDS },
          description: '参会专家 kind 列表(2-4 个)；省略则用默认选品决策委员会',
        },
        rounds: { type: 'number', description: '1=各自独立给意见；2=多加一轮看到彼此后修正的辩论。默认 1' },
        context: { type: 'string', description: '可选：补充背景/数据，会原样发给每位专家' },
      },
      required: ['question'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    await assertAgentRunActive(ctx);
    const subagent = this.moduleRef.get(SubagentService, { strict: false });
    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });

    const question = String(input?.question ?? '').trim();
    if (!question) {
      return {
        output: { error: '缺少 question——请给出要委员会评估的决策问题。' },
        creditsCharged: 0,
        provenance: { source: 'mixed', confidence: 0.1, note: '缺少决策问题，未召开委员会（无数据产出）。' },
      };
    }
    const context = typeof input?.context === 'string' ? input.context.trim() : '';

    // 校验/裁剪 panel：只保留真实存在的 kind，去重，2-4 人。
    let panel: SubagentKind[] = Array.isArray(input?.panel)
      ? (input.panel as any[]).map(String).filter((k): k is SubagentKind => (SUBAGENT_KINDS as string[]).includes(k))
      : [];
    panel = Array.from(new Set(panel));
    if (panel.length < 2) panel = DEFAULT_COMMITTEE.slice();
    panel = panel.slice(0, 4);

    const rounds = Math.max(1, Math.min(Number(input?.rounds) || 1, 2));
    const baseCtx = { tenantId: ctx.tenantId, userId: ctx.userId, parentConversationId: ctx.conversationId, agentRunId: ctx.agentRunId, assertRunActive: ctx.assertRunActive, signal: ctx.signal };

    const intro = context ? `${question}\n\n【背景/数据】\n${context}` : question;

    // ── Round 1：各专家独立判断（互相看不到，避免从众偏差） ──
    const task1 =
      `${intro}\n\n请以你的专业视角给出判断：\n` +
      `1) 结论(明确支持/反对/有条件支持)；2) 关键依据(用你的工具取真实数据，别编)；3) 主要风险/前提。简洁，≤200字。`;
    let views = await this.spawnPanel(subagent, panel, task1, baseCtx);

    let debated = false;
    // ── Round 2（可选）：看到彼此意见后辩论 + 修正 ──
    if (rounds >= 2 && views.filter((v) => v.ok).length >= 2) {
      const peers = views
        .filter((v) => v.ok)
        .map((v) => `【${KIND_LABELS[v.kind]}】${v.view}`)
        .join('\n\n');
      const task2 =
        `${intro}\n\n以下是其他专家的意见：\n${peers}\n\n` +
        `请指出你认同/反对其中哪些点并说明，然后给出你**修正后的最终结论**(若维持原判也要说明为什么不被说服)。简洁，≤200字。`;
      views = await this.spawnPanel(subagent, panel, task2, baseCtx);
      debated = true;
    }

    const finalViews = views.filter((v) => v.ok);
    if (finalViews.length === 0) {
      return {
        output: { error: '所有专家子助手均未能产出意见(可能运行时未就绪)。', panel: panel.map((k) => KIND_LABELS[k]) },
        creditsCharged: 5,
        provenance: { source: 'mixed', confidence: 0.2, note: '委员会未能产出有效意见（专家子助手运行时未就绪）。' },
      };
    }

    // ── 裁判：综合 → 共识/分歧/少数派/裁决/置信度/下一步 ──
    const judgeUser =
      `决策问题：${intro}\n\n各专家最终意见：\n` +
      finalViews.map((v) => `【${KIND_LABELS[v.kind]}】\n${v.view}`).join('\n\n') +
      `\n\n请按 schema 综合裁决。`;
    await assertAgentRunActive(ctx);
    const judged = await structured.complete<any>({
      system: JUDGE_SYSTEM,
      user: judgeUser,
      schema: JUDGE_SCHEMA as any,
      model: 'sonnet',
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      reasonTag: 'multi_agent_judge',
      maxRetries: 1,
    });

    const decision = judged.ok ? judged.data : null;
    const toolCalls = finalViews.reduce((s, v) => s + (v.toolCalls || 0), 0);

    return {
      output: {
        question,
        panel: panel.map((k) => ({ kind: k, label: KIND_LABELS[k] })),
        rounds,
        debated,
        experts: finalViews.map((v) => ({ kind: v.kind, label: KIND_LABELS[v.kind], view: v.view })),
        decision: decision ?? { error: '裁判合并失败', raw_views: finalViews.map((v) => v.view) },
      },
      artifacts: [
        {
          kind: 'multi_agent_panel' as any,
          data: {
            question,
            panel: panel.map((k) => KIND_LABELS[k]),
            rounds,
            debated,
            experts: finalViews.map((v) => ({ label: KIND_LABELS[v.kind], view: v.view })),
            decision,
          },
        } as any,
      ],
      creditsCharged: 15 + toolCalls * 5 + (decision ? 10 : 0),
      provenance: {
        source: 'mixed',
        confidence: decision?.confidence ?? 0.5,
        note: '多专家委员会综合裁决：内部由多位专家子助手(各自混合真实/估算/合成的子工具结果)独立产出后由 judge 合并；引用具体数字以专家自身依据为准。',
      },
    };
  }

  /** 并行召集 panel 内每位专家跑同一个 task；单个失败不拖累整体。 */
  private async spawnPanel(
    subagent: SubagentService,
    panel: SubagentKind[],
    task: string,
    baseCtx: Pick<MCPToolContext, 'tenantId' | 'userId' | 'agentRunId' | 'assertRunActive' | 'signal'> & { parentConversationId?: string },
  ): Promise<Array<{ kind: SubagentKind; ok: boolean; view: string; toolCalls: number }>> {
    return Promise.all(
      panel.map(async (kind) => {
        try {
          const r = await subagent.spawn({ ...baseCtx, kind, task });
          const view = String(r?.result ?? '').trim();
          return { kind, ok: !!view, view, toolCalls: r?.toolCallCount ?? 0 };
        } catch (e: any) {
          baseCtx.signal?.throwIfAborted();
          if (/^agent_run_(not_active|state_unavailable)$/.test(e?.message)) throw e;
          return { kind, ok: false, view: `(${KIND_LABELS[kind]} 未产出：${e?.message ?? 'error'})`, toolCalls: 0 };
        }
      }),
    );
  }
}

export const MULTI_AGENT_TOOLS = [MultiAgentPanelTool];
