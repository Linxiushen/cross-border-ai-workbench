import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StructuredOutputService } from '../../modules/structured/structured-output.service';
import { MCPRegistry } from '../mcp.registry';

// 客户反馈里常配图(破损/划痕/发霉/错发/包装问题…)。VOC 必须能"看图"——复用项目已有的
// Qwen-VL(vision_analyze)对每张反馈图做客观识别，把"图里看到的问题"并入文本一起打标。
const VOC_VL_PROMPT =
  '这是客户反馈里附带的图片。客观描述图中与产品/订单问题相关的内容：有无 破损/裂纹/划痕/污渍/发霉/变形/掉漆/缺件/错发(发错商品)/与描述不符/包装破损 等；以及产品类型、可见文字(标签/吊牌/批次号)。只描述看到的客观事实，不揣测，1–2 句简短中文。';

/** 从一条反馈对象里收集图片来源(URL 或已上传 asset_id)。 */
function imagesOf(x: any): { url?: string; assetId?: string }[] {
  const out: { url?: string; assetId?: string }[] = [];
  const push = (v: any) => { const s = typeof v === 'string' ? v.trim() : ''; if (s) out.push(/^https?:\/\//i.test(s) ? { url: s } : { assetId: s }); };
  push(x?.imageUrl); push(x?.image_url);
  if (Array.isArray(x?.imageUrls)) x.imageUrls.forEach(push);
  if (Array.isArray(x?.images)) x.images.forEach(push);
  if (x?.assetId) out.push({ assetId: String(x.assetId) });
  if (x?.asset_id) out.push({ assetId: String(x.asset_id) });
  return out;
}
async function mapPool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (idx < items.length) { const i = idx++; await fn(items[i]); }
  }));
}

/**
 * voc_tag —— 专业级 VOC(Voice of Customer)数据预处理 + 打标签流水线。
 *
 * 对标世界顶级 VOC(Medallia/Qualtrics/Thematic/Chattermill)的做法，落成一条确定性可控的流水线：
 *   清洗 → 去重 → 语言识别 → **PII 脱敏(在送 LLM 之前，隐私默认安全)** →
 *   逐条打标(ABSA 方面级情感 + 情绪 + 意图 + 严重度 + 多标签主题分类) → 确定性聚合(主题频次/
 *   负面占比/痛点优先级/意图分布/可行动建议路由到部门)。
 *
 * 打标体系(分层、多标签、可版本化、~10 大类，对标 30-50 标签的甜区)针对跨境电商 VOC。
 * 诚实：只对你提供的真实反馈打标，绝不编造反馈；标签是对真实文本的分析(provenance=mixed)。
 */

const TAXONOMY_VERSION = 'ecom-voc-v1';
// 分层标签体系(Category)。每个大类下的子主题让 LLM 据文本细分，但大类固定，保证可比性。
const CATEGORIES = [
  '产品质量(做工/耐用/材质/功能缺陷/与描述不符)',
  '尺寸与兼容(尺码/尺寸/兼容性)',
  '物流履约(配送速度/破损/丢件/包装)',
  '退货换货(退款/退货流程/换货)',
  '价格价值(价格/性价比/促销)',
  '客服体验(响应/态度/解决问题)',
  '易用性(安装/说明书/操作)',
  '外观设计(颜值/颜色/款式)',
  'Listing与期望(图文不符/信息缺失/误导)',
  '竞品对比(与其他品牌比较)',
  '正面好评(满意/推荐/复购)',
  '其它',
];
// 主题 → 责任部门(闭环路由)
const ROUTE: Record<string, string> = {
  '产品质量': '供应链/质检', '尺寸与兼容': '产品/供应链', '物流履约': '履约/物流', '退货换货': '客服/履约',
  '价格价值': '定价/运营', '客服体验': '客服', '易用性': '产品/说明书', '外观设计': '产品/设计',
  'Listing与期望': '运营/Listing', '竞品对比': '产品/市场', '正面好评': '营销(可做素材)', '其它': '运营',
};

function norm(s: string): string { return String(s ?? '').replace(/\s+/g, ' ').trim(); }
function redactPII(s: string): { text: string; types: string[] } {
  const types = new Set<string>();
  let t = s;
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, () => { types.add('email'); return '[EMAIL]'; });
  t = t.replace(/\b(?:\+?\d[\d\s-]{7,}\d)\b/g, () => { types.add('phone'); return '[PHONE]'; });
  t = t.replace(/\b\d{2,}[A-Z0-9-]{6,}\b/gi, () => { types.add('order_id'); return '[ID]'; }); // 订单号/长编号
  t = t.replace(/https?:\/\/\S+/g, () => { types.add('url'); return '[URL]'; });
  t = t.replace(/@[A-Za-z0-9_]{3,}/g, () => { types.add('handle'); return '[HANDLE]'; });
  return { text: t, types: [...types] };
}

@Injectable()
export class VocTagTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}

  definition: MCPToolDefinition = {
    name: 'voc_tag',
    description:
      '专业 VOC(客户之声)数据预处理 + 打标签(支持图片)。把一批客户反馈(评论/工单/调研/留言，可带图)做：清洗→去重→识别语言→**PII 脱敏(送模型前)**→**图片识别(对反馈配图调 Qwen-VL 看出 破损/错发/发霉/包装等问题，并入文本)**→逐条打标(方面级情感 ABSA + 情绪 + 意图 + 严重度 + 多标签主题分类)→聚合出 主题频次/负面占比/痛点优先级/意图分布/可行动建议(路由到部门)。' +
      '卖家说"帮我分析/处理这批评论或客户反馈、做 VOC、打标签、情感/主题分析、提取痛点"时用它。入参 items(反馈数组，每条 {text, rating?, source?})或 text(整段，会自动按行/编号切)。' +
      '**重要：把用户给的每条反馈原文逐条传进来，不要自己预先改写/合并/省略/脱敏**——清洗、去重、PII 脱敏、打标都由本工具完成；你改写过的文本会丢失 PII 与细节。' +
      '**反馈带图就把图的 URL 或 asset_id 随对应 item 一起传进来(items[].imageUrl / asset_id)，本工具内部会调 Qwen-VL 识别，不要为此另外单独调 vision_analyze。**诚实：只对真实文本/图片打标，不编造。',
    input_schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: '反馈数组，每条 {text?, rating?(1-5), source?, imageUrl?/imageUrls?/asset_id?}。反馈带图(破损/错发等)就把图的 URL 或已上传 asset_id 一起传，会自动调 Qwen-VL 识别图里的问题并入打标。与 text 二选一',
          items: { type: 'object', properties: { text: { type: 'string' }, rating: { type: 'number' }, source: { type: 'string' }, imageUrl: { type: 'string' }, imageUrls: { type: 'array', items: { type: 'string' } }, asset_id: { type: 'string' } } },
        },
        text: { type: 'string', description: '整段反馈文本(每行/每条一段，会自动切分)' },
        images: { type: 'array', description: '整批反馈附带的图片 URL/asset_id 列表(当反馈主要是图片时用)', items: { type: 'string' } },
        product: { type: 'string', description: '产品/品类名(可选，帮助方面归类)' },
      },
    },
    avgDurationSec: 8,
    complexity: 'medium',
    preferredTier: 'sonnet',
    estimateCredits: (input: any) => {
      const n = Array.isArray(input?.items) ? input.items.length : String(input?.text ?? '').split('\n').filter((x: string) => x.trim()).length;
      return Math.max(5, Math.min(60, Math.ceil(n * 0.6)));
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    // ── 解析 + 清洗 + 去重 + PII 脱敏(确定性，送 LLM 前)─────────────────
    // 切分：先按换行；切不开再按"1. / 2、/ 3)"这类编号清单切(用户常把多条反馈写在一行)。
    const splitBlob = (text: string): string[] => {
      let parts = text.split(/\r?\n+/).map(norm).filter((x) => x.length >= 2);
      if (parts.length <= 1) {
        const num = text.split(/(?:^|[\s；;])\s*\d{1,3}\s*[.、)]\s*/).map(norm).filter((x) => x.length >= 2);
        if (num.length > parts.length) parts = num;
      }
      return parts;
    };
    type Img = { url?: string; assetId?: string };
    let raw: { text: string; rating?: number; source?: string; images?: Img[] }[] = [];
    if (Array.isArray(input?.items)) {
      raw = input.items.flatMap((x: any) => {
        const text = typeof x === 'string' ? x : String(x?.text ?? '');
        const meta = typeof x === 'string' ? {} : { rating: num(x?.rating), source: x?.source };
        const imgs = typeof x === 'string' ? [] : imagesOf(x);
        if (imgs.length) return [{ text: norm(text), ...meta, images: imgs }]; // 带图的反馈当一条整体，不拆
        const subs = splitBlob(text);
        return (subs.length > 1 ? subs : [text]).map((t) => ({ text: norm(t), ...meta }));
      });
    } else if (typeof input?.text === 'string') {
      raw = splitBlob(input.text).map((t) => ({ text: t }));
    }
    const topImgs = imagesOf(input ?? {}); // 顶层 images(纯图反馈/整批附图)
    if (topImgs.length) raw.push({ text: '（仅图片反馈）', images: topImgs });
    raw = raw.map((r) => ({ ...r, text: norm(r.text) })).filter((r) => (r.text && r.text.length >= 2) || (r.images && r.images.length));
    if (raw.length === 0) return { output: { error: '没有可处理的反馈。请用 items(数组，每条可带 text 和/或 imageUrl/imageUrls/asset_id)或 text(整段)传入真实客户反馈。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '无输入' } as any };

    const received = raw.length;
    const seen = new Set<string>();
    const deduped: { text: string; rating?: number; source?: string; piiTypes: string[]; images?: Img[] }[] = [];
    for (const r of raw) {
      const hasImg = !!r.images?.length;
      const key = r.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 120);
      if (!hasImg && seen.has(key)) continue; // 带图的不去重(图各异)
      if (!hasImg) seen.add(key);
      const { text, types } = redactPII(r.text);
      deduped.push({ text, rating: r.rating, source: r.source, piiTypes: types, images: r.images });
      if (deduped.length >= 50) break; // 单次封顶 50 条(控成本)；更多请分批/交 voc_analyst 子助手
    }
    const truncated = received > deduped.length && deduped.length >= 50;

    // ── 图片识别(Qwen-VL via vision_analyze)：把反馈图里看到的问题并入文本一起打标 ────
    let imagesAnalyzed = 0;
    const reg = this.moduleRef.get(MCPRegistry, { strict: false }) as MCPRegistry | undefined;
    if (reg) {
      const jobs: { d: typeof deduped[number]; img: Img }[] = [];
      let budget = 12; // 单次最多识别 12 张图，控成本/延迟
      for (const d of deduped) for (const img of d.images ?? []) { if (budget-- <= 0) break; jobs.push({ d, img }); }
      await mapPool(jobs, 4, async (job) => {
        try {
          const r = await reg.get('vision_analyze').execute(
            { ...(job.img.url ? { image_url: job.img.url } : { asset_id: job.img.assetId }), prompt: VOC_VL_PROMPT },
            ctx,
          );
          const a = (r as any)?.output?.analysis;
          if (a && typeof a === 'string') { job.d.text = `${job.d.text} [图片显示: ${a.trim()}]`.trim(); imagesAnalyzed++; }
        } catch { /* VL 不可用 / 图无法访问 → 跳过该图，文本照常打标 */ }
      });
    }

    const structured = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    if (!structured) return { output: { error: 'VOC 打标模型暂不可用(StructuredOutputService 未就绪)' }, creditsCharged: 0, provenance: { source: 'unavailable', confidence: 0, note: 'no structured svc' } as any };

    // ── 逐条打标(LLM 结构化输出，ABSA + 多标签)───────────────────────────
    const system =
      `你是世界级 VOC(客户之声)分析师。对每条客户反馈做**方面级情感分析(ABSA)**与多标签归类。规则：\n` +
      `- 主题(themes)只能从这个固定大类里选(可多选)，选不到归"其它"：${CATEGORIES.map((c) => c.split('(')[0]).join(' / ')}。\n` +
      `- aspects: 抽取被评价的具体方面+观点+极性，如 {aspect:"电池续航", opinion:"用一天就没电", polarity:"negative"}。\n` +
      `- sentiment 整体极性 positive/negative/neutral/mixed；score -1..1；emotion 一个词(如 失望/愤怒/满意/惊喜/中性)；\n` +
      `- intent: complaint/praise/question/suggestion/churn_risk(流失风险)/return_intent(想退货)/other；severity 1-5(1轻5严重，安全/退款/质量问题给高分)。\n` +
      `- 只依据文本本身判断，**不要编造**文本里没有的信息。文本已做 PII 脱敏([EMAIL]/[PHONE]等)，照常分析。中文输出标签。`;
    const user = JSON.stringify({ product: input?.product ?? undefined, feedback: deduped.map((d, i) => ({ i, rating: d.rating, text: d.text })) });
    const itemSchema = {
      type: 'object',
      properties: {
        i: { type: 'number' }, lang: { type: 'string' }, sentiment: { type: 'string', enum: ['positive', 'negative', 'neutral', 'mixed'] },
        score: { type: 'number' }, emotion: { type: 'string' },
        intent: { type: 'string', enum: ['complaint', 'praise', 'question', 'suggestion', 'churn_risk', 'return_intent', 'other'] },
        severity: { type: 'number' }, actionable: { type: 'boolean' },
        themes: { type: 'array', items: { type: 'string' } },
        aspects: { type: 'array', items: { type: 'object', properties: { aspect: { type: 'string' }, opinion: { type: 'string' }, polarity: { type: 'string' } }, required: ['aspect', 'polarity'] } },
      },
      required: ['i', 'sentiment', 'intent', 'severity', 'themes'],
    };
    const r = await structured.complete<{ items: any[] }>({
      system, user,
      schema: { type: 'object', properties: { items: { type: 'array', items: itemSchema } }, required: ['items'] } as any,
      model: 'sonnet', reasonTag: 'voc_tag', tenantId: ctx.tenantId, maxRetries: 1,
    });
    if (!r.ok) return { output: { error: `VOC 打标失败：${r.error}` }, creditsCharged: 3, provenance: { source: 'unavailable', confidence: 0, note: r.error } as any };

    const tagged = (r.data.items ?? []).map((t: any) => {
      const src = deduped[t.i] ?? {};
      const cat = (Array.isArray(t.themes) ? t.themes : []).map((th: string) => canonCat(th));
      return { ...t, themes: [...new Set(cat)], rating: (src as any).rating, piiTypes: (src as any).piiTypes ?? [], source: (src as any).source };
    });

    // ── 聚合(确定性)：主题频次/负面占比/痛点优先级/意图分布/路由建议 ───────────
    const byTheme: Record<string, { n: number; neg: number; sevSum: number }> = {};
    const intentDist: Record<string, number> = {};
    let neg = 0, withPII = 0;
    for (const t of tagged) {
      if (t.sentiment === 'negative') neg++;
      if ((t.piiTypes ?? []).length) withPII++;
      intentDist[t.intent] = (intentDist[t.intent] ?? 0) + 1;
      for (const th of t.themes.length ? t.themes : ['其它']) {
        byTheme[th] = byTheme[th] ?? { n: 0, neg: 0, sevSum: 0 };
        byTheme[th].n++; if (t.sentiment === 'negative') byTheme[th].neg++; byTheme[th].sevSum += num(t.severity) ?? 3;
      }
    }
    const themeRows = Object.entries(byTheme).map(([theme, v]) => {
      const negPct = Math.round((v.neg / v.n) * 100);
      const avgSev = round2(v.sevSum / v.n);
      const painScore = round2((v.n / tagged.length) * (negPct / 100) * avgSev); // 量×负面×严重度
      return { theme, count: v.n, sharePct: Math.round((v.n / tagged.length) * 100), negPct, avgSeverity: avgSev, painScore, route: ROUTE[theme] ?? '运营' };
    }).sort((a, b) => b.painScore - a.painScore);

    const ratings = tagged.map((t: any) => num(t.rating)).filter((x: any) => typeof x === 'number') as number[];
    const avgRating = ratings.length ? round2(ratings.reduce((a, b) => a + b, 0) / ratings.length) : null;
    const negRate = Math.round((neg / tagged.length) * 100);
    const topPains = themeRows.filter((r) => r.negPct >= 40 && r.count >= 2).slice(0, 5);
    const actions = topPains.map((p) => `[${p.theme} → ${p.route}] 占 ${p.sharePct}%、负面 ${p.negPct}%、严重度 ${p.avgSeverity}：优先处理(改产品/物流/listing 视主题而定)，处理后回测该主题负面占比。`);
    const churn = tagged.filter((t: any) => t.intent === 'churn_risk' || t.intent === 'return_intent').length;

    return {
      output: {
        product: input?.product ?? undefined,
        taxonomyVersion: TAXONOMY_VERSION,
        stats: { received, tagged: tagged.length, dedupedRemoved: received - deduped.length, imagesAnalyzed, piiRedacted: withPII, negativeRatePct: negRate, avgRating, churnOrReturnIntent: churn, truncated },
        topPainPoints: topPains,
        themeBreakdown: themeRows,
        intentDistribution: intentDist,
        items: tagged,
        recommendedActions: actions.length ? actions : ['负面集中度不高，维持现状；可把"正面好评"主题里的金句做营销素材。'],
        summary: `共处理 ${tagged.length} 条(去重 ${received - deduped.length}，脱敏 ${withPII})。整体负面率 ${negRate}%${avgRating != null ? `，均分 ${avgRating}★` : ''}${churn ? `，${churn} 条有流失/退货意向` : ''}。最该先解决：${topPains.slice(0, 3).map((p) => p.theme).join('、') || '无突出痛点'}。`,
      },
      creditsCharged: Math.max(5, Math.ceil(tagged.length * 0.6)),
      provenance: { source: 'mixed', confidence: 0.8, note: '逐条标签为 LLM 对你提供的真实反馈做的方面级情感/主题分析；频次/占比/痛点优先级为确定性聚合。PII 已在送模型前用规则脱敏。未编造任何反馈内容。', breakdown: { items: 'estimated', themeBreakdown: 'real', stats: 'real' } } as any,
    };
  }
}

function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function num(v: any): number | undefined { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : undefined; }
function canonCat(theme: string): string {
  const t = String(theme ?? '');
  const hit = CATEGORIES.find((c) => c.startsWith(t) || t.startsWith(c.split('(')[0]) || c.split('(')[0] === t);
  return hit ? hit.split('(')[0] : (t || '其它');
}

export const VOC_TOOLS = [VocTagTool] as const;
