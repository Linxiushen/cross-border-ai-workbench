import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { StructuredOutputService, StructuredJSONSchema } from '../../modules/structured/structured-output.service';
import { WebSearchService } from '../../modules/web-search/web-search.service';
import { gatherGrounding, groundedProvenance } from './tool-grounding';

/**
 * competitor_compare —— 把"我的 ASIN"与多个竞品 ASIN 横向对比（价格 / BSR / 评分 / 评论数 / 主图 / 视频 / A+）。
 *
 * 真实性（[[data-honesty]]）：
 *  - 优先对每个 ASIN 联网搜真实 listing 资料（WEB_SEARCH_PROVIDER，prod=qwen），把真实片段交给 LLM
 *    **从片段里抽取**每个字段，抽不到的字段一律 null（"不许猜"）——不再用 charCode 哈希凭空合成。
 *  - avg_competitor_price / avg_competitor_reviews / gap_findings 用与原来**完全一致的确定性阈值逻辑**
 *    在抽取出来的真实行上计算（数字仍是确定性算的，不是模型编的）。
 *  - 拿不到任何真实资料（未配置联网 / 无命中 / 无 LLM）时，诚实降级：返回 metrics 全 null 的行 +
 *    "未接入真实竞品数据，请连 SP-API 或开启联网搜索" 的提示，provenance 保持 'synthetic'，**绝不**哈希造数。
 */
@Injectable()
export class CompetitorCompareTool implements MCPTool {
  private readonly logger = new Logger(CompetitorCompareTool.name);
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'competitor_compare',
    description:
      '把"我的 ASIN"与多个竞品 ASIN 横向对比：价格 / BSR / 评分 / 评论数 / 主图样式 / 标题关键词 / A+ 内容 / 视频。输出对比表 + 差异化建议。' +
      '数据来源：会对每个 ASIN 联网搜索真实 listing 资料并由 LLM 从中**抽取**各字段（抽不到的字段为 null，不猜）；' +
      'avg_competitor_price / avg_competitor_reviews / gap_findings 在抽取出的真实行上用确定性阈值计算。' +
      'provenance.source 在至少抽到一条真实资料时标 "mixed"。' +
      '若未配置联网搜索或全部 ASIN 都搜不到资料，则返回 metrics 全为 null 的行 + 提示连接 SP-API / 开启联网，' +
      'provenance.source 仍标 "synthetic"——此时不要把空数据当真实竞争分析陈述。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        my_asin: { type: 'string', description: '我的商品 ASIN' },
        competitor_asins: { type: 'array', items: { type: 'string' }, description: '竞品 ASIN 列表（2-5 个）' },
        marketplace: { type: 'string', enum: ['US', 'UK', 'DE', 'JP'] },
      },
      required: ['my_asin', 'competitor_asins'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const marketplace = String(input.marketplace || 'US').trim();
    const allAsins: string[] = [input.my_asin, ...(Array.isArray(input.competitor_asins) ? input.competitor_asins : [])]
      .filter(Boolean)
      .map(String);

    const webSearch = this.moduleRef.get(WebSearchService, { strict: false }) as WebSearchService | undefined;
    const structured = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    const configured = !!(webSearch && webSearch.isConfigured());

    // ── 1) 逐 ASIN 联网取真实 listing 资料（互不影响：Promise.allSettled + try/catch）──
    let groundedCount = 0;
    let webProvider = '';
    const perAsin: Array<{ asin: string; is_mine: boolean; text: string; grounded: boolean }> = [];

    if (configured) {
      const settled = await Promise.allSettled(
        allAsins.map(async (asin, i) => {
          try {
            const g = await gatherGrounding(this.moduleRef, {
              query: `Amazon ${marketplace || 'US'} ${asin} listing price rating reviews BSR A+ content video`,
              market: marketplace || 'US',
              count: 5,
            });
            if (g.source === 'web_search' && g.text) {
              if (!webProvider && g.provider) webProvider = g.provider;
              return { asin, is_mine: i === 0, text: g.text, grounded: true };
            }
          } catch (e: any) {
            this.logger.warn(`competitor_compare grounding failed for ${asin}: ${e?.message ?? e}`);
          }
          return { asin, is_mine: i === 0, text: '', grounded: false };
        }),
      );
      for (const s of settled) {
        if (s.status === 'fulfilled') {
          perAsin.push(s.value);
          if (s.value.grounded) groundedCount++;
        }
      }
    } else {
      for (let i = 0; i < allAsins.length; i++) perAsin.push({ asin: allAsins[i], is_mine: i === 0, text: '', grounded: false });
    }

    // ── 2) 诚实降级：拿不到任何真实资料 / 没有 LLM → 返回 null metrics 行，保持 synthetic，绝不造数 ──
    if (groundedCount === 0 || !structured) {
      const rows = perAsin.map((p) => ({
        asin: p.asin,
        is_mine: p.is_mine,
        title_length: null,
        price_usd: null,
        bsr: null,
        rating: null,
        review_count: null,
        image_count: null,
        has_video: null,
        has_a_plus: null,
      }));
      const reason = !configured
        ? '未配置联网搜索（WEB_SEARCH_PROVIDER）且未接入 SP-API Catalog'
        : !structured
          ? '联网取到资料但 LLM（StructuredOutputService）不可用，无法从片段抽取字段'
          : '所有 ASIN 都未搜到可用的真实 listing 资料';
      const honestMsg = `无真实竞品数据：${reason}。请接入 SP-API 或开启联网搜索后重试——本工具不会用占位/哈希值伪造价格/BSR/评分/评论。`;
      return {
        output: {
          my_asin: input.my_asin,
          compared_count: Math.max(0, perAsin.length - 1),
          rows,
          avg_competitor_price: null,
          avg_competitor_reviews: null,
          gap_findings: [honestMsg],
          _note: honestMsg,
        },
        artifacts: [
          { kind: 'json', text: JSON.stringify({ rows, message: honestMsg, provenance: 'synthetic' }) },
        ],
        creditsCharged: 0,
        provenance: {
          source: 'synthetic',
          confidence: 0,
          note:
            'competitor_compare 未取得真实竞品数据（' + reason + '）。' +
            '返回的 metrics 全为 null（诚实空值，非哈希合成）；接入 SP-API Catalog 或开启联网搜索后可得真实对比。',
        },
      };
    }

    // ── 3) 有真实资料：把每个 ASIN 的真实片段交给 LLM，从中**抽取**字段（抽不到 → null，不许猜）──
    const groundingText = perAsin
      .map((p) =>
        p.grounded
          ? `### ASIN ${p.asin}${p.is_mine ? '（我的商品）' : '（竞品）'} 联网真实资料：\n${p.text}`
          : `### ASIN ${p.asin}${p.is_mine ? '（我的商品）' : '（竞品）'}：未搜到真实资料（该 ASIN 所有字段请置 null）`,
      )
      .join('\n\n');

    const r = await structured.complete<{ rows: ExtractedRow[] }>({
      system: EXTRACT_SYSTEM,
      user: buildExtractUser({ marketplace, asins: perAsin.map((p) => ({ asin: p.asin, is_mine: p.is_mine })), groundingText }),
      schema: EXTRACT_SCHEMA,
      model: 'sonnet',
      maxRetries: 1,
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      reasonTag: 'competitor_compare',
    });

    if (!r.ok) {
      // LLM 抽取失败：仍然诚实——返回 null metrics，保持 synthetic（不退回造数）。
      const rows = perAsin.map((p) => ({
        asin: p.asin, is_mine: p.is_mine,
        title_length: null, price_usd: null, bsr: null, rating: null,
        review_count: null, image_count: null, has_video: null, has_a_plus: null,
      }));
      const msg = `已联网取到真实资料，但字段抽取失败：${r.error}。未伪造任何数值，请稍后重试。`;
      return {
        output: { my_asin: input.my_asin, compared_count: Math.max(0, perAsin.length - 1), rows, avg_competitor_price: null, avg_competitor_reviews: null, gap_findings: [msg], _note: msg },
        creditsCharged: 5,
        provenance: { source: 'synthetic', confidence: 0, note: 'competitor_compare：联网成功但 LLM 抽取失败，返回空值未造数。' },
      };
    }

    // 把 LLM 抽取的行对齐到我们已知的 ASIN 顺序 / is_mine（以 grounding 输入为准，避免模型乱序/造行）。
    const extractedByAsin = new Map<string, ExtractedRow>();
    for (const er of Array.isArray(r.data.rows) ? r.data.rows : []) {
      if (er && typeof er.asin === 'string') extractedByAsin.set(er.asin, er);
    }
    const rows = perAsin.map((p) => {
      const er = extractedByAsin.get(p.asin);
      return {
        asin: p.asin,
        is_mine: p.is_mine,
        title_length: numOrNull(er?.title_length),
        price_usd: numOrNull(er?.price_usd),
        bsr: numOrNull(er?.bsr),
        rating: numOrNull(er?.rating),
        review_count: numOrNull(er?.review_count),
        image_count: numOrNull(er?.image_count),
        has_video: boolOrNull(er?.has_video),
        has_a_plus: boolOrNull(er?.has_a_plus),
      };
    });

    // ── 4) 在真实行上用**与原来完全一致的确定性阈值逻辑**计算 avg / gap（null 字段安全跳过）──
    const mine = rows[0];
    const competitors = rows.slice(1);
    const priceVals = competitors.map((r2) => r2.price_usd).filter((v): v is number => typeof v === 'number');
    const reviewVals = competitors.map((r2) => r2.review_count).filter((v): v is number => typeof v === 'number');
    const avgPrice = priceVals.length ? priceVals.reduce((s, v) => s + v, 0) / priceVals.length : null;
    const avgReviews = reviewVals.length ? reviewVals.reduce((s, v) => s + v, 0) / reviewVals.length : null;

    const findings: string[] = [];
    if (mine && typeof mine.price_usd === 'number' && avgPrice !== null && mine.price_usd > avgPrice * 1.15)
      findings.push(`定价偏高 ${Math.round((mine.price_usd / avgPrice - 1) * 100)}%（vs 竞品均价 $${avgPrice.toFixed(2)}）`);
    if (mine && typeof mine.review_count === 'number' && avgReviews !== null && mine.review_count < avgReviews * 0.5)
      findings.push(`评论数明显不足（你 ${mine.review_count} vs 竞品均值 ${Math.round(avgReviews)}）— 优先做 review 召集`);
    const compsWithVideo = competitors.filter((c) => c.has_video === true);
    const compsVideoKnown = competitors.filter((c) => c.has_video !== null);
    if (mine && mine.has_video === false && compsVideoKnown.length > 0 && compsWithVideo.length > compsVideoKnown.length / 2)
      findings.push(`你没视频，但 ${compsWithVideo.length}/${compsVideoKnown.length} 个竞品有视频`);
    if (mine && mine.has_a_plus === false) findings.push(`没做 A+ 内容（头部多数都有）`);
    if (mine && typeof mine.title_length === 'number' && mine.title_length < 130)
      findings.push(`标题偏短（${mine.title_length} 字符），建议补齐到 180-200`);

    if (findings.length === 0)
      findings.push('你在已知维度上不落后；部分字段来源未披露已置空（null），下一步重点在差异化卖点的视觉表达。');

    const base = {
      source: 'estimated' as const,
      confidence: 0.55,
      note:
        'competitor_compare：每行字段由 LLM 从该 ASIN 的真实联网资料中抽取（抽不到的字段为 null，未猜测）；' +
        'avg/gap 为确定性阈值计算。真实 ASIN/BSR/精确月搜索量若资料未明确给出则为 null。',
    };
    const provenance = groundedProvenance(base, { text: groundingText, source: 'web_search', provider: webProvider || webSearch?.providerName(), resultCount: groundedCount });

    return {
      output: {
        my_asin: input.my_asin,
        compared_count: competitors.length,
        rows,
        avg_competitor_price: avgPrice !== null ? +avgPrice.toFixed(2) : null,
        avg_competitor_reviews: avgReviews !== null ? Math.round(avgReviews) : null,
        gap_findings: findings,
        grounding: { source: 'web_search', provider: webProvider || webSearch?.providerName(), grounded_asins: groundedCount, total_asins: perAsin.length },
        _note:
          `字段由 LLM 从 ${groundedCount}/${perAsin.length} 个 ASIN 的真实联网资料中抽取；资料未明确给出的字段为 null（未猜测）。` +
          'avg/gap 为确定性阈值计算，可信但仍建议接入 SP-API Catalog 以获取权威价格/BSR；上架决策前请人工复核。',
      },
      artifacts: [
        { kind: 'json', text: JSON.stringify({ rows, findings, provenance: provenance.source }) },
      ],
      creditsCharged: 80,
      provenance,
    };
  }
}

// ─────────────────────────────────────────────────────────────
interface ExtractedRow {
  asin: string;
  is_mine?: boolean;
  title_length?: number | null;
  price_usd?: number | null;
  bsr?: number | null;
  rating?: number | null;
  review_count?: number | null;
  image_count?: number | null;
  has_video?: boolean | null;
  has_a_plus?: boolean | null;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function boolOrNull(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

const EXTRACT_SCHEMA: StructuredJSONSchema = {
  type: 'object',
  properties: {
    rows: {
      type: 'array',
      description: '每个输入 ASIN 一行；只许从给到的真实资料里抽取，抽不到的字段填 null。',
      items: {
        type: 'object',
        properties: {
          asin: { type: 'string', description: '原样回填输入的 ASIN' },
          is_mine: { type: 'boolean', description: '是否为"我的商品"（按输入标注回填）' },
          title_length: { type: ['integer', 'null'], description: 'listing 标题字符长度；资料未给标题则 null' },
          price_usd: { type: ['number', 'null'], description: '售价（折成 USD 数值）；资料未明确给价则 null' },
          bsr: { type: ['integer', 'null'], description: 'Best Sellers Rank 数字；资料未给则 null（不要猜）' },
          rating: { type: ['number', 'null'], description: '星级 1-5；资料未给则 null' },
          review_count: { type: ['integer', 'null'], description: '评论总数；资料未给则 null' },
          image_count: { type: ['integer', 'null'], description: '主图/图片数量；资料未给则 null' },
          has_video: { type: ['boolean', 'null'], description: '是否有视频；资料未明确说明则 null' },
          has_a_plus: { type: ['boolean', 'null'], description: '是否有 A+ 内容；资料未明确说明则 null' },
        },
        required: ['asin'],
      },
    },
  },
  required: ['rows'],
};

const EXTRACT_SYSTEM =
  '你是 Amazon 竞品数据抽取器。只能从给到的「联网真实资料」里抽取每个 ASIN 的字段，**严禁猜测或编造**。' +
  '凡资料中没有明确出现的数值/事实，对应字段必须填 null（尤其是真实 BSR、精确评论数、精确月搜索量、确切价格——拿不准就 null）。' +
  '不要把不同 ASIN 的数据张冠李戴；每个 ASIN 只用它自己那段资料。' +
  '把输入里给的 asin 原样回填、is_mine 按标注回填。只通过 respond_with_structured_output 工具返回 JSON。';

function buildExtractUser(o: {
  marketplace: string;
  asins: Array<{ asin: string; is_mine: boolean }>;
  groundingText: string;
}): string {
  return [
    `目标市场: ${o.marketplace}`,
    `需要抽取的 ASIN（请输出同样数量的 rows，asin/is_mine 原样回填）：`,
    ...o.asins.map((a) => `- ${a.asin}${a.is_mine ? '（is_mine=true，我的商品）' : '（is_mine=false，竞品）'}`),
    '',
    '以下是每个 ASIN 的真实联网资料。只许据此抽取，资料没写的字段一律 null（不要猜）：',
    o.groundingText,
    '',
    '请逐 ASIN 抽取，输出 rows[]。',
  ].join('\n');
}
