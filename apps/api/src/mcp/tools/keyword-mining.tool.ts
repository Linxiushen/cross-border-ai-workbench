import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition, ProvenanceTag } from '../mcp.types';
import { StructuredOutputService, StructuredJSONSchema } from '../../modules/structured/structured-output.service';
import { gatherGrounding, groundedProvenance } from './tool-grounding';

/**
 * keyword_mining —— 给一个种子词，挖相关长尾词 + 意图 + 定性竞争度。
 *
 * 真实性（[[data-honesty]]）：
 *  - 联网取到真实市场资料时：用 LLM 从**真实网页文本**里提炼真实存在的长尾变体（不再把固定 24
 *    个修饰词盲拼到种子上，避免 "noise cancelling yoga mat" 这种胡话）；每条带 intent + 定性
 *    relative_competition（easy/medium/hard）。**绝不**编造 monthly_search_volume / CPC —— 这些
 *    需要 Brand Analytics / Helium10 才有，LLM 没有数据源，宁可不给。provenance 标 'mixed'。
 *  - 没有联网 provider / 没命中时：诚实降级——保留模板长尾词（仅作灵感），但**不再**把 Math.random
 *    的搜索量/CPC/竞争度当真实数字输出（已移除），provenance 仍标 'synthetic'。
 *
 * 兄弟实现 keyword-intel.service.ts 的 expandSeed 也是同样思路（LLM 扩词 + 联网 grounding）。
 */
@Injectable()
export class KeywordMiningTool implements MCPTool {
  private readonly logger = new Logger(KeywordMiningTool.name);
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'keyword_mining',
    description:
      'Amazon / TikTok / Google Trends 关键词挖掘。给一个种子词，联网搜真实市场资料并提炼相关长尾词，' +
      '每条带购买意图（intent）+ 定性竞争度（easy/medium/hard）。' +
      '✅ 联网取到资料时：长尾词从**真实网页文本**提炼，provenance 标 "mixed"。' +
      '⚠ 无论是否联网，本工具都**不输出** monthly_search_volume / CPC 数字 —— 真实搜索量/CPC 需接入 ' +
      'Helium10 / Brand Analytics / Jungle Scout，LLM 无数据源，编造即违规。' +
      '⚠ 未联网（无 provider / 未命中）时退化为模板长尾词，仅作选词灵感，provenance 标 "synthetic"。',
    avgDurationSec: 6,
    preferredTier: 'sonnet',
    complexity: 'medium',
    cache: { ttlSeconds: 3600 }, // 关键词调研 1h
    likelyFollowedBy: ['listing_generate', 'ad_optimize'],
    input_schema: {
      type: 'object',
      properties: {
        seed: { type: 'string', description: '种子关键词（如 "wireless earbuds"）' },
        marketplace: { type: 'string', enum: ['US', 'UK', 'DE', 'JP'], description: '目标市场' },
        max_results: { type: 'integer', minimum: 5, maximum: 100, description: '返回数量（默认 20）' },
      },
      required: ['seed'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const seed = String(input.seed ?? '').trim();
    const marketplace = input.marketplace ?? 'US';
    const n = Math.min(input.max_results ?? 20, 100);

    // ── 1) Grounding：联网取该种子词的真实市场资料 ──
    const grounding = await gatherGrounding(this.moduleRef, {
      query: `${seed} amazon ${marketplace} related keywords long tail search terms buyer intent`,
      market: input.marketplace,
      count: 6,
    });

    const structured =
      grounding.source !== 'none'
        ? (this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined)
        : undefined;

    // ── 2) 联网到了 + 有 LLM：从真实资料提炼真实长尾词 ──
    if (grounding.source !== 'none' && structured) {
      const cap = Math.min(n, 40);
      const r = await structured.complete<ExtractedKeywords>({
        system: SYSTEM_PROMPT,
        user: buildUserPrompt({ seed, marketplace, cap, groundingText: grounding.text }),
        schema: OUTPUT_SCHEMA,
        model: 'sonnet',
        maxRetries: 1,
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        reasonTag: 'keyword_mining',
      });

      if (r.ok) {
        const variants = normalizeVariants(r.data.keywords, seed, cap);
        if (variants.length) {
          const easy = variants.filter((v) => v.relative_competition === 'easy');
          const base: ProvenanceTag = {
            source: 'estimated',
            confidence: 0.6,
            note:
              'keyword_mining：长尾词由 LLM 从联网搜到的真实市场资料中提炼，并标注购买意图与定性竞争度。' +
              '不含真实搜索量/CPC（无数据源，未编造）；定性竞争度为模型判断，仅供选词排序参考，需人工复核。',
          };
          return {
            output: {
              seed,
              marketplace,
              total_keywords: variants.length,
              easy_opportunities: easy.length,
              variants,
              _note:
                '长尾词提炼自联网搜到的真实市场资料（grounding），每条带购买意图 + 定性竞争度（easy/medium/hard）。' +
                '本结果**不含**月搜索量/CPC 数字（无 Brand Analytics/Helium10 数据源，不编造）；' +
                'easy/medium/hard 是模型对相对竞争的定性判断，仅供选词排序，投放前请用真实工具核实。',
            },
            artifacts: [
              {
                kind: 'json',
                text: JSON.stringify({
                  seed,
                  stats: { total: variants.length, easy: easy.length },
                  keywords: variants,
                  provenance: 'mixed',
                }),
              },
            ],
            creditsCharged: 50,
            provenance: groundedProvenance(base, grounding),
          };
        }
        this.logger.warn(`keyword_mining: LLM returned no usable variants for seed="${seed}", falling back to template`);
      } else {
        this.logger.warn(`keyword_mining LLM extraction failed for seed="${seed}": ${r.error}`);
      }
    }

    // ── 3) 诚实降级：无联网 provider / 未命中 / LLM 失败 ──
    // 保留模板长尾词作选词灵感，但不再输出 Math.random 的搜索量/CPC/竞争度（已移除，避免冒充真实数据）。
    const variants = TEMPLATE_MODIFIERS.slice(0, n).map((m) => ({
      keyword: `${m} ${seed}`,
    }));

    return {
      output: {
        seed,
        marketplace,
        total_keywords: variants.length,
        variants,
        _warning:
          'TEMPLATE FALLBACK — 未取得联网真实资料（无 web-search provider 或未命中），长尾词为「固定修饰词 + 种子词」' +
          '机械拼接，仅可作选词灵感（部分组合可能不通顺）。本结果**不含**月搜索量/CPC/竞争度数字 —— ' +
          '真实数据需接入 Helium10 / Brand Analytics。请勿把这些词当作经验证的市场词。',
      },
      artifacts: [
        {
          kind: 'json',
          text: JSON.stringify({
            seed,
            stats: { total: variants.length },
            keywords: variants,
            provenance: 'synthetic',
          }),
        },
      ],
      creditsCharged: 50,
      provenance: {
        source: 'synthetic',
        confidence: 0,
        note:
          'keyword_mining 未联网：长尾词为模板修饰词 + 种子词的机械组合，可作 ideation 起点。' +
          '无 Brand Analytics / Helium10 / Jungle Scout 集成，且未编造任何搜索量/CPC/竞争度数字（已省略）。' +
          '配置 WEB_SEARCH_PROVIDER 后可改为从真实市场资料提炼长尾词。',
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────

const TEMPLATE_MODIFIERS = [
  'best', 'cheap', 'wireless', 'noise cancelling', 'for gym', 'kids',
  'for running', 'review', 'vs', 'with mic', 'rechargeable', 'budget',
  '2026', 'reddit', 'small ears', 'sport', 'gaming', 'pro', 'mini',
  'long battery', 'waterproof', 'comfortable', 'oem', 'wholesale',
];

interface ExtractedKeyword {
  keyword: string;
  intent: 'informational' | 'commercial' | 'branded' | 'long_tail' | 'navigational';
  relative_competition: 'easy' | 'medium' | 'hard';
}
interface ExtractedKeywords {
  keywords: ExtractedKeyword[];
}

const OUTPUT_SCHEMA: StructuredJSONSchema = {
  type: 'object',
  properties: {
    keywords: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '真实存在、与种子词强相关的长尾搜索词（小写、通顺）' },
          intent: {
            type: 'string',
            enum: ['informational', 'commercial', 'branded', 'long_tail', 'navigational'],
            description: '购买/搜索意图',
          },
          relative_competition: {
            type: 'string',
            enum: ['easy', 'medium', 'hard'],
            description: '定性相对竞争度（非数字；仅依据资料中的信号定性判断）',
          },
        },
        required: ['keyword', 'intent', 'relative_competition'],
      },
    },
  },
  required: ['keywords'],
};

const SYSTEM_PROMPT =
  '你是 Amazon SEO 关键词挖掘专家。给定一个种子词和一段联网搜到的真实市场资料，' +
  '从资料里提炼**真实存在且与种子词强相关**的长尾搜索词（buyer intent / 长尾变体 / 相关概念）。\n' +
  '硬规则：\n' +
  '• 只输出与种子词语义相关、通顺的词；绝不把无关修饰词机械拼到种子上（如不要产出 "noise cancelling yoga mat" 这类胡话）。\n' +
  '• 每条标注 intent（informational/commercial/branded/long_tail/navigational）与 relative_competition（easy/medium/hard，定性）。\n' +
  '• **严禁**输出任何月搜索量、CPC、竞争度分数等数字 —— 你没有 Brand Analytics/Helium10 数据源，这些都会是编造。relative_competition 只能是 easy/medium/hard 三档定性判断。\n' +
  '• 优先采用资料中实际出现的词；资料没覆盖的就别硬凑。只通过 respond_with_structured_output 工具返回 JSON。';

function buildUserPrompt(o: { seed: string; marketplace: string; cap: number; groundingText: string }): string {
  return [
    `种子词: ${o.seed}`,
    `目标市场: ${o.marketplace}`,
    `请提炼最多 ${o.cap} 个与种子词强相关的真实长尾词，每条带 intent + relative_competition（定性，禁数字）。`,
    `\n以下是联网搜到的真实市场资料（请据此提炼，只用其中真实出现的词与信号，不要编造）：\n${o.groundingText}`,
  ].join('\n');
}

/** 归一化 LLM 输出：去空、去重、限定枚举、压到 cap。 */
function normalizeVariants(raw: ExtractedKeyword[] | undefined, seed: string, cap: number): ExtractedKeyword[] {
  const intents = new Set(['informational', 'commercial', 'branded', 'long_tail', 'navigational']);
  const comps = new Set(['easy', 'medium', 'hard']);
  const seen = new Set<string>();
  const out: ExtractedKeyword[] = [];
  for (const k of Array.isArray(raw) ? raw : []) {
    const keyword = String(k?.keyword ?? '').replace(/\s+/g, ' ').trim();
    if (!keyword) continue;
    const key = keyword.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      keyword,
      intent: intents.has(k?.intent as any) ? k.intent : 'long_tail',
      relative_competition: comps.has(k?.relative_competition as any) ? k.relative_competition : 'medium',
    });
    if (out.length >= cap) break;
  }
  return out;
}
