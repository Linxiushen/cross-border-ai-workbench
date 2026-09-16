import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition, ProvenanceTag } from '../mcp.types';
import { StructuredOutputService, StructuredJSONSchema } from '../../modules/structured/structured-output.service';
import { gatherGrounding, groundingPromptBlock, groundedProvenance } from './tool-grounding';

@Injectable()
export class ReviewSummaryTool implements MCPTool {
  private readonly logger = new Logger(ReviewSummaryTool.name);
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'review_summary',
    description:
      '竞品评论 VOC 摘要。输入 ASIN，返回 top 痛点 + top 卖点 + 改进建议 + 情感分布（定性）。' +
      '**优先联网**：自动搜该 ASIN 的真实评论/吐槽/好评资料作 grounding，再由 LLM 严格从中提炼 —— 只总结资料里真实出现的声音，不编造。' +
      '联网命中时 provenance.source 标记为 "mixed"；** 联网不可用时降级为固定中文池子合成的演示数据，标记 "synthetic"**，' +
      '此时必须明示"以下评论摘要为演示数据，未连接真实评论抓取，请勿据此判断真实用户声音"。' +
      '注意：真实评论的精确条数 / 星级分布无法从网页可靠获取，故不返回"已分析 N 条评论"，只给参与分析的网页来源数。' +
      '想要逐条真实 VOC（精确 mentions/星级）请改用 review_mine 工具（如已接入 SP-API）。',
    avgDurationSec: 8,
    preferredTier: 'haiku',
    complexity: 'low',
    cache: { ttlSeconds: 86400 }, // 评论摘要 24h —— 评论池变化慢
    input_schema: {
      type: 'object',
      properties: {
        asin: { type: 'string', description: '商品 ASIN' },
        marketplace: { type: 'string', enum: ['US', 'UK', 'DE', 'JP'] },
        max_reviews: { type: 'integer', minimum: 100, maximum: 5000 },
      },
      required: ['asin'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    // 流式进度：分四阶段 push tool_progress 事件给前端 (toolUseId 由 runtime 在 ctx 里传)
    const toolUseId = (ctx as any).toolUseId as string | undefined;
    const emitProgress = (phase: string, ratio?: number, detail?: string) => {
      if (toolUseId && ctx.emit) ctx.emit({ type: 'tool_progress', toolUseId, phase, ratio, detail });
    };
    const asin = String(input.asin || '').trim();
    const marketplace = String(input.marketplace || 'US').trim();

    // ── 1) Grounding：联网搜该 ASIN 的真实评论资料（痛点/好评/对比），避免凭空编 VOC ──
    emitProgress('fetching_reviews', 0.2, `Searching real reviews for ${asin}`);
    const g = await gatherGrounding(this.moduleRef, {
      query: `${asin} amazon ${marketplace} reviews complaints pros cons what customers say`,
      market: input.marketplace,
      count: 8,
    });

    // ── 2) 联网命中 → 用 LLM 严格从资料里提炼 VOC（只总结真实出现的声音，不编造）──
    if (g.source !== 'none') {
      const structured = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
      if (structured) {
        emitProgress('clustering', 0.6, 'Synthesizing VOC from web sources');
        const r = await structured.complete<SynthesizedVoc>({
          system: SYSTEM_PROMPT,
          user: buildUserPrompt({ asin, marketplace, grounding: groundingPromptBlock(g, `ASIN ${asin} 的真实评论`) }),
          schema: OUTPUT_SCHEMA,
          model: 'sonnet',
          maxRetries: 1,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          reasonTag: 'review_summary',
        });
        emitProgress('synthesizing', 0.95, 'Formatting summary');
        if (r.ok) {
          const data = r.data;
          const pains = sanitizeVoc(data.top_pain_points);
          const strengths = sanitizeVoc(data.top_selling_points);
          const distribution = sanitizeSentiment(data.sentiment_distribution);
          const suggestions = (Array.isArray(data.improvement_suggestions) ? data.improvement_suggestions : [])
            .filter((s) => typeof s === 'string' && s.trim())
            .slice(0, 5);
          const base: ProvenanceTag = {
            source: 'estimated',
            confidence: 0.55,
            note:
              'review_summary：痛点/卖点/情感分布由 LLM 严格从联网搜到的真实评论资料中提炼，只保留资料里出现的声音。' +
              '精确 mention 数 / 星级分布无法从网页可靠获取，故为定性总结，需人工复核。',
          };
          return {
            output: {
              asin,
              web_sources_analyzed: g.resultCount,
              sentiment_distribution: distribution,
              top_pain_points: pains,
              top_selling_points: strengths,
              improvement_suggestions: suggestions,
              grounding: { source: g.source, provider: g.provider },
              _note:
                'VOC 来自联网搜到的真实评论资料，由 LLM 提炼（mixed）。痛点/卖点为定性总结；' +
                '精确评论条数、mention 计数与星级分布无法从网页可靠获取，未提供（如需逐条精确数据请用 review_mine）。' +
                '建议人工抽查原始评论后再据此决策。',
            },
            artifacts: [
              {
                kind: 'review_breakdown' as any,
                data: {
                  asin,
                  web_sources: g.resultCount,
                  sentiment: distribution,
                  pains,
                  strengths,
                  provenance: 'mixed',
                },
              } as any,
            ],
            creditsCharged: 100,
            provenance: groundedProvenance(base, g),
          };
        }
        this.logger.warn(`review_summary LLM synthesis failed: ${r.error}; falling back to synthetic pool`);
      }
      // structured 不可用或 LLM 失败 → 落到下方诚实合成兜底
    }

    // ── 3) 诚实兜底：联网不可用（或 LLM 不可用/失败）时，用固定池子 + RNG 合成演示数据 ──
    //    这是 honest fallback：明确标 synthetic，不冒充真实 VOC。
    emitProgress('synthesizing', 0.9, 'Synthesizing placeholder summary (no web grounding)');
    const PAIN_POINTS_POOL = [
      '电池续航不达预期（声称 8h，实际 5-6h）',
      '右耳麦克风偶发故障',
      'Bluetooth 5.0 配对不稳定',
      '充电盒磁吸力弱，盖子易松',
      '耳塞做工偏硬，戴 2 小时耳朵痛',
      '高频音过亮，长时间听疲劳',
      '说明书翻译有误（西班牙语区）',
      '触控操作太敏感，误触频繁',
      '没有主动降噪（ANC），跟描述不符',
    ];
    const SELLING_POINTS_POOL = [
      '价格相比 AirPods 便宜 70%',
      '低频饱满，听流行音乐表现好',
      '充电盒颜值高',
      '佩戴轻便（4g/单只）',
      '快充：10 分钟充电用 1.5 小时',
      'IPX5 防水，跑步出汗无忧',
      '客服响应快（24h 内）',
      '降噪在嘈杂地铁里表现优秀',
    ];
    const seed = asin.split('').reduce((a: number, c: string) => a + c.charCodeAt(0), 0);
    const distribution = {
      positive: +(0.55 + (seed % 100) / 1000).toFixed(2),
      neutral: 0.15,
      negative: 0,
    };
    distribution.negative = +(1 - distribution.positive - distribution.neutral).toFixed(2);

    // 诚实兜底只给定性 issue —— 不返回 mentions / pct / 已分析条数（与联网路径一致，
    // 也符合 description 承诺“不返回‘已分析 N 条评论’”）。精确计数无法可靠获得，绝不合成。
    const pickN = (pool: string[], n: number, salt: number) =>
      Array.from({ length: n }).map((_, i) => {
        const item = pool[(seed + salt + i * 7) % pool.length];
        return { issue: item };
      });

    const pains = pickN(PAIN_POINTS_POOL, 5, 0);
    const strengths = pickN(SELLING_POINTS_POOL, 5, 100);

    return {
      output: {
        asin,
        sentiment_distribution: distribution,
        top_pain_points: pains,
        top_selling_points: strengths,
        improvement_suggestions: [
          `针对 "${pains[0].issue}" → 在 Listing 卖点图明确标注，或改进硬件`,
          `放大 "${strengths[0].issue}" → 作为主图卖点 #1，A+ 着重表达`,
          `差评里 "${pains[1].issue}" → 客服 SOP 优先处理，争取 review 删除`,
        ],
        _warning:
          'SYNTHETIC PLACEHOLDER DATA — 联网评论抓取不可用，本次未取得真实评论资料。' +
          'pain points and selling points are picked from a fixed pool keyed by ASIN charCode. ' +
          'Sentiment percentages are derived from a hash, not real Amazon reviews; ' +
          '本路径不返回已分析评论条数 / mention 计数（无法从任何来源可靠获得，绝不合成）。 ' +
          'The claim "自动拉 5000 条评论" in the description is aspirational; nothing is fetched.',
      },
      artifacts: [
        {
          kind: 'review_breakdown' as any,
          data: {
            asin,
            sentiment: distribution,
            pains, strengths,
            provenance: 'synthetic',
          },
        } as any,
      ],
      creditsCharged: 100,
      provenance: {
        source: 'synthetic',
        confidence: 0,
        note:
          'review_summary 未取得真实评论 grounding（联网搜索不可用/无命中或 LLM 不可用）。5 pains + 5 strengths 从固定池子里按 ASIN charCode 确定性选取；不返回已分析评论条数 / mention 计数（无法可靠获得，绝不合成）。' +
          'For real VOC analysis use the review_mine tool against a tenant with bound Amazon credentials.',
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────
interface VocItem {
  issue: string;
  /** 仅当资料里确有可佐证的"提及"信号时给（定性，如 "多条提及"）；无法量化时省略。 */
  mentions?: number;
  evidence?: string;
}
interface SynthesizedVoc {
  top_pain_points: VocItem[];
  top_selling_points: VocItem[];
  sentiment_distribution?: { positive?: number; neutral?: number; negative?: number };
  improvement_suggestions: string[];
}

const OUTPUT_SCHEMA: StructuredJSONSchema = {
  type: 'object',
  properties: {
    top_pain_points: {
      type: 'array',
      description: '从资料里真实出现的负面声音中提炼的痛点（最多 5 条）；资料没体现就返回空数组，不要编。',
      items: {
        type: 'object',
        properties: {
          issue: { type: 'string', description: '痛点（中文，简短）' },
          mentions: { type: 'integer', description: '仅当资料里能数到大致提及次数时填；不确定就省略，绝不编造。' },
          evidence: { type: 'string', description: '资料里支撑此痛点的一句原文/转述（简短）' },
        },
        required: ['issue'],
      },
    },
    top_selling_points: {
      type: 'array',
      description: '从资料里真实出现的正面声音中提炼的卖点（最多 5 条）；资料没体现就返回空数组。',
      items: {
        type: 'object',
        properties: {
          issue: { type: 'string', description: '卖点（中文，简短）' },
          mentions: { type: 'integer', description: '仅当资料里能数到大致提及次数时填；不确定就省略。' },
          evidence: { type: 'string', description: '资料里支撑此卖点的一句原文/转述（简短）' },
        },
        required: ['issue'],
      },
    },
    sentiment_distribution: {
      type: 'object',
      description: '仅当资料里能合理判断好/中/差倾向时给 0-1 的占比（粗略定性）；判断不出就整体省略，不要硬填。',
      properties: {
        positive: { type: 'number' },
        neutral: { type: 'number' },
        negative: { type: 'number' },
      },
    },
    improvement_suggestions: {
      type: 'array',
      description: '基于上述真实痛点/卖点给的可执行改进建议（中文，最多 5 条）。',
      items: { type: 'string' },
    },
  },
  required: ['top_pain_points', 'top_selling_points', 'improvement_suggestions'],
};

const SYSTEM_PROMPT =
  '你是 Amazon 竞品 VOC（用户之声）分析师。任务：仅根据给到的“真实评论资料”提炼该商品的痛点、卖点、情感倾向与改进建议。\n' +
  '铁律（违反即失败）：\n' +
  '• 只总结资料里真实出现的声音；资料没提到的痛点/卖点一律不要写。若资料里看不出任何痛点（或卖点），对应数组返回 []。\n' +
  '• 绝不编造数字：mention 次数只有在资料里能数出来时才填，否则省略该字段；绝不臆造精确搜索量、星级、销量、ASIN。\n' +
  '• 情感分布只有在资料能合理判断时才给（粗略占比），否则整体省略。\n' +
  '• 用简体中文输出 issue 与建议。只通过 respond_with_structured_output 工具返回 JSON。';

function buildUserPrompt(o: { asin: string; marketplace: string; grounding: string }): string {
  return [
    `目标商品 ASIN：${o.asin}（市场：${o.marketplace}）`,
    '请只依据下面的真实资料提炼 VOC（痛点/卖点/情感/改进建议），资料没体现的不要写：',
    o.grounding,
    '\n再次强调：不要编造资料里没有的数字、星级或具体提及次数。',
  ].join('\n');
}

// ─────────────────────── 提炼结果清洗（去掉无法诚实佐证的字段）───────────────────────
function sanitizeVoc(items: VocItem[] | undefined): VocItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((it) => it && typeof it.issue === 'string' && it.issue.trim())
    .slice(0, 5)
    .map((it) => {
      const out: VocItem = { issue: it.issue.trim() };
      // 只保留 LLM 确有佐证的提及数（>0 的有限整数），否则丢弃 —— 不冒充精确计数。
      if (typeof it.mentions === 'number' && Number.isFinite(it.mentions) && it.mentions > 0) {
        out.mentions = Math.round(it.mentions);
      }
      if (typeof it.evidence === 'string' && it.evidence.trim()) out.evidence = it.evidence.trim();
      return out;
    });
}

function sanitizeSentiment(
  s: { positive?: number; neutral?: number; negative?: number } | undefined,
): { positive: number; neutral: number; negative: number } | null {
  if (!s) return null;
  const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const p = num(s.positive);
  const n = num(s.neutral);
  const ng = num(s.negative);
  // 资料判断不出情感倾向时（全为空）→ 不硬填。
  if (p === null && n === null && ng === null) return null;
  return { positive: p ?? 0, neutral: n ?? 0, negative: ng ?? 0 };
}
