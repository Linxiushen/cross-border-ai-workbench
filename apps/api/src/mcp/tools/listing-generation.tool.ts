import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { StructuredOutputService, StructuredJSONSchema } from '../../modules/structured/structured-output.service';
import { WebSearchService } from '../../modules/web-search/web-search.service';
import { GuardrailPipelineService } from '../../modules/guardrail/guardrail-pipeline.service';

/**
 * listing_generate —— Amazon Listing 生成（2025/2026 算法适配 + 关键词 grounding，不凭空写）。
 *
 * 设计要点（对应卖家最新关心的"乱七八糟算法"）：
 *  - A10：标题/五点/描述/后台词都参与索引；标题与前 1000 bytes 五点权重最高 → 主关键词前置。
 *  - COSMO（语义知识图谱）：写使用场景/人群/搭配/相关概念，让 Amazon 理解"意图"而非只匹配字符串。
 *  - Rufus（生成式购物助手）：像在回答顾客提问那样写，覆盖材质/尺寸/适配/保养/为什么选你。
 *  - 2025-01 标题新规：≤200 字符（部分服饰≤125）、同词(含复数)≤2 次、除 - : ( ) 外不用特殊符号/emoji。
 *  - 后台搜索词：≤249 bytes、空格分隔无逗号、不重复前台词、不含任何品牌、放同义词/长尾/拼写变体/(US)西语。
 *  - 合规红线：不用 best/#1/guaranteed、不用医疗宣称(cure/treat/FDA approved…)、不绝对化。
 *
 * 真实性：用 LLM 生成创意文案（provenance=estimated），但**基于用户给的关键词 / 联网搜到的真实市场词**
 * 来写（grounding），并对所有硬规则做**确定性校验**（字符/字节/重复/违禁词），输出可上架前直接核对。
 */
@Injectable()
export class ListingGenerationTool implements MCPTool {
  private readonly logger = new Logger(ListingGenerationTool.name);
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'listing_generate',
    description:
      '生成 Amazon Listing（标题/5 条五点/描述/后台搜索词/A+ 大纲），**适配 2025-2026 最新算法**（A10 索引 + COSMO 语义 + Rufus 生成式搜索）并做硬规则校验。' +
      '**不凭空写**：优先用你提供的 keywords；没有则自动联网搜该品类真实市场词作 grounding。' +
      '若已有竞品调研/关键词，请通过 keywords / competitor_titles / product_details 传入，质量更高。' +
      '输出为 AI 草稿（provenance=estimated），含逐项合规/字节校验，建议人工复核后上架。',
    avgDurationSec: 12,
    preferredTier: 'sonnet',
    complexity: 'high',
    likelyFollowedBy: ['image_generate', 'restricted_words_checker', 'listing_quality_audit'],
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '品类/产品 (e.g. "wireless earbuds", "斗柜 6-drawer dresser")' },
        marketplace: { type: 'string', enum: ['US', 'UK', 'DE', 'JP', 'CA', 'FR', 'IT', 'ES'], description: '目标市场（决定文案语言）' },
        brand: { type: 'string', description: '品牌名（可选；标题开头用）' },
        selling_points: { type: 'array', items: { type: 'string' }, description: '核心卖点（可选，3-6 条）' },
        keywords: { type: 'array', items: { type: 'string' }, description: '真实关键词（可选；来自卖家精灵/关键词调研。给了就以此为索引锚点，不联网）' },
        product_details: { type: 'string', description: '产品规格/材质/尺寸/适用人群/兼容性等（可选；越详细越准，避免编造参数）' },
        competitor_titles: { type: 'array', items: { type: 'string' }, description: '竞品标题（可选；用于学习词汇与结构，不抄袭）' },
        is_apparel: { type: 'boolean', description: '是否服饰类（标题上限 125 字符），默认 false' },
      },
      required: ['category', 'marketplace'],
    },
    estimateCredits: () => 60,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const category = String(input.category || '').trim();
    const marketplace = String(input.marketplace || 'US').trim();
    const brand = input.brand ? String(input.brand).trim() : '';
    const isApparel = input.is_apparel === true;
    const titleLimit = isApparel ? 125 : 200;
    const sellingPoints: string[] = Array.isArray(input.selling_points) ? input.selling_points.filter(Boolean).map(String) : [];
    const providedKeywords: string[] = Array.isArray(input.keywords) ? input.keywords.filter(Boolean).map(String) : [];
    const competitorTitles: string[] = Array.isArray(input.competitor_titles) ? input.competitor_titles.filter(Boolean).map(String) : [];

    const structured = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    const webSearch = this.moduleRef.get(WebSearchService, { strict: false }) as WebSearchService | undefined;

    // ── 1) Grounding：拿真实市场词，避免"凭空写" ──
    let groundingText = '';
    let groundingSource: 'provided_keywords' | 'web_search' | 'none' = 'none';
    let webProvider = '';
    if (providedKeywords.length) {
      groundingText = `卖家提供的真实关键词（务必把高优先级的几条编进标题与靠前的五点）：\n${providedKeywords.join('、')}`;
      groundingSource = 'provided_keywords';
    } else if (webSearch && webSearch.isConfigured()) {
      try {
        const g = await webSearch.groundingBlock(`${category} amazon ${marketplace} best seller features keywords`, { count: 6, market: marketplace });
        if (g && g.text) {
          groundingText = `联网搜到的该品类真实市场资料（提炼其中的高频词/卖点/使用场景用于撰写，不要照抄）：\n${g.text.slice(0, 3500)}`;
          groundingSource = 'web_search';
          webProvider = g.provenance?.source ?? webSearch.providerName();
        }
      } catch (e: any) {
        this.logger.warn(`listing grounding web_search failed: ${e?.message ?? e}`);
      }
    }

    // ── 2) 没有 LLM 就不硬编一份假精修文案（诚实降级） ──
    if (!structured) {
      return {
        output: { error: 'LLM 未配置（StructuredOutputService 不可用），无法生成 listing。' },
        creditsCharged: 0,
        provenance: { source: 'estimated', confidence: 0, note: 'LLM 未接入，未生成。' },
      };
    }

    // ── 3) LLM 生成（编码全部最新规则）──
    const r = await structured.complete<GeneratedListing>({
      system: SYSTEM_PROMPT,
      user: buildUserPrompt({ category, marketplace, brand, isApparel, titleLimit, sellingPoints, productDetails: input.product_details ? String(input.product_details) : '', competitorTitles, groundingText }),
      schema: OUTPUT_SCHEMA,
      model: 'sonnet',
      maxRetries: 1,
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      reasonTag: 'listing_generate',
    });

    if (!r.ok) {
      return {
        output: { error: `生成失败：${r.error}` },
        creditsCharged: 5,
        provenance: { source: 'estimated', confidence: 0, note: 'LLM 结构化输出失败。' },
      };
    }

    // ── 4) 确定性校验（硬规则：字符/字节/重复/违禁词）→ 算法合规 + 诚实 ──
    const gen = r.ok ? r.data : ({} as GeneratedListing);
    const title = oneLine(gen.title || '');
    const bullets = (Array.isArray(gen.bullets) ? gen.bullets : []).slice(0, 5).map(oneLine);
    while (bullets.length < 5) bullets.push('');
    const description = (gen.description || '').trim();
    // 后台词清洗：去逗号/标点、去重、去品牌、压到 ≤249 bytes
    const backend = cleanBackendTerms(gen.backend_search_terms || '', brand);

    const validation = validateListing({ title, titleLimit, bullets, backend, description, marketplace });

    // 输出护栏(补 validateListing 没覆盖的维度：竞品提及 / PII / 毒性)。warn-only：只报告不改写，
    // listing 自身的违禁词/字节硬校验仍在 validation 里;两者合起来给一份更全的"上架前体检"。
    let guardrail: any = undefined;
    try {
      const gp = this.moduleRef.get(GuardrailPipelineService, { strict: false });
      if (gp) {
        const listingText = [title, ...bullets, description].filter(Boolean).join('\n');
        const gr = gp.run(
          listingText,
          { compliance_claim: 'warn', competitor_mention: 'warn', pii_leak: 'warn', banned_phrase: 'warn', toxicity: 'warn' } as any,
          { locale: marketplace === 'US' ? 'en' : 'zh' },
        );
        if (gr.violations.length > 0) {
          guardrail = {
            riskScore: gp.riskScore(gr),
            violations: gr.violations.map((v) => ({ code: v.code, message: v.message, severity: v.severity })),
          };
        }
      }
    } catch {
      /* fail-open：护栏不可用不阻塞生成 */
    }

    return {
      output: {
        marketplace,
        title,
        bullets,
        description,
        backend_search_terms: backend.text,
        aplus_outline: Array.isArray(gen.aplus_outline) ? gen.aplus_outline.slice(0, 6) : [],
        keywords_used: Array.isArray(gen.keywords_used) ? gen.keywords_used.slice(0, 30) : [],
        rationale: gen.rationale || '',
        grounding: { source: groundingSource, provider: webProvider || undefined },
        validation,
        guardrail,
        _note:
          'AI 草稿（estimated）：标题/五点/描述/后台词均已按 2025 Amazon 算法规则撰写并做了字符/字节/重复/违禁词校验；' +
          (groundingSource === 'none'
            ? '⚠ 本次无关键词 grounding（未提供 keywords 且联网搜索不可用），词汇为模型推断，建议接入卖家精灵/关键词调研后重生成。'
            : '词汇基于真实市场资料 grounding。') +
          ' 上架前请人工复核合规与品类特定规则（如服饰/电子/食品的额外要求）。',
      },
      creditsCharged: 60,
      provenance: {
        source: groundingSource === 'web_search' ? 'mixed' : 'estimated',
        confidence: groundingSource === 'none' ? 0.45 : 0.65,
        note:
          'listing_generate：LLM 撰写的 Amazon listing 草稿，已编码 A10/COSMO/Rufus 与 2025 标题/后台词/合规规则,并做确定性硬校验。' +
          (groundingSource === 'web_search'
            ? `市场词汇来自联网搜索(${webProvider})grounding;文案本身为 AI 创作,需人工复核。`
            : groundingSource === 'provided_keywords'
              ? '索引锚点用了卖家提供的真实关键词;文案为 AI 创作,需人工复核。'
              : '无 grounding,词汇为模型推断,务必人工复核;建议接入关键词数据后重生成。'),
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────
interface GeneratedListing {
  title: string;
  bullets: string[];
  description: string;
  backend_search_terms: string;
  aplus_outline?: string[];
  keywords_used?: string[];
  rationale?: string;
  compliance_notes?: string[];
}

const OUTPUT_SCHEMA: StructuredJSONSchema = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '标题，目标语言，≤上限字符' },
    bullets: { type: 'array', items: { type: 'string' }, minItems: 5, maxItems: 5, description: '5 条五点，benefit-led' },
    description: { type: 'string', description: '产品描述，对话式，~150-200 词' },
    backend_search_terms: { type: 'string', description: '后台搜索词，空格分隔，≤249 bytes，无品牌无逗号，不重复前台词' },
    aplus_outline: { type: 'array', items: { type: 'string' }, description: '4-6 个 A+ 内容模块建议' },
    keywords_used: { type: 'array', items: { type: 'string' }, description: '实际编进文案的主要关键词' },
    rationale: { type: 'string', description: '一句话说明索引/卖点策略（简短）' },
    compliance_notes: { type: 'array', items: { type: 'string' }, description: '已规避的合规风险点（简短）' },
  },
  required: ['title', 'bullets', 'description', 'backend_search_terms'],
};

const SYSTEM_PROMPT =
  `你是顶级 Amazon Listing 优化专家,精通 2025-2026 最新搜索机制并据此撰写。务必同时为三层系统优化:\n` +
  `① A10 关键词索引(标题/五点/描述/后台词都被索引;标题与五点"前 1000 字节"权重最高)。\n` +
  `② COSMO 语义知识图谱(理解意图与关系):写清使用场景、适用人群、搭配/相关品、解决的问题,让 Amazon"懂"你的产品而非只匹配字符串。\n` +
  `③ Rufus 生成式购物助手(会通读你的标题/五点/描述/图/评论来回答顾客提问):像在自然对话中回答顾客"这个适不适合我/能不能…"那样写。\n\n` +
  `硬规则(必须遵守):\n` +
  `• 语言:按目标市场——US/UK/CA=英文,DE=德文,FR=法文,IT=意文,ES=西文,JP=日文。\n` +
  `• 标题:≤给定字符上限;结构=品牌+主关键词+核心属性/型号+1-2 个关键卖点;主关键词尽量前置;可读、像人写的,别堆砌;同一个词(含其复数/变体)出现不超过 2 次;除连字符 - 冒号 : 圆括号 ( ) 外不要用特殊符号/星号/emoji;不要 best/#1/top/guaranteed 之类不可证实或绝对化用语。\n` +
  `• 五点(正好 5 条):每条"讲收益不只讲参数"(feature→benefit,回答"为什么/对我有什么用");把最重要的关键词放在靠前的几条且每条靠前位置(只有前 1000 字节被索引);每条≤250 字符;5 条覆盖不同维度(核心功能/材质做工/尺寸适配/使用场景与人群/保养或售后);自然融入语义相关词。\n` +
  `• 描述:对话式、~150-200 词,主动回答顾客常见疑问(尺寸是否合适、如何使用、如何保养、为什么选你),融入长尾与相关词,不堆砌、不违规。\n` +
  `• 后台搜索词:一行、空格分隔、**不要逗号或任何标点**;≤249 字节;**不要重复标题/五点里已出现的词**(浪费空间);**不含任何品牌**(自己或竞品);放同义词、长尾短语、拼写变体、相关概念;US 市场再加几个常见西班牙语同义词。\n` +
  `• A+ 大纲:给 4-6 个 A+ 内容模块建议(如对比表、使用场景图、材质工艺、尺寸图、品牌故事、FAQ)。\n` +
  `• 合规红线:禁止医疗/功效宣称(cure/treat/prevent/heal/anti-bacterial/antibacterial/FDA approved/prescription strength 等),禁止绝对化与不可证实的最高级(best/#1/most/guaranteed/money-back)。\n\n` +
  `真实性:基于给到的关键词与市场资料来写,不要编造不存在的规格/认证/数据;不确定的参数就不要写死。只通过 respond_with_structured_output 工具返回 JSON。`;

function buildUserPrompt(o: {
  category: string; marketplace: string; brand: string; isApparel: boolean; titleLimit: number;
  sellingPoints: string[]; productDetails: string; competitorTitles: string[]; groundingText: string;
}): string {
  const lines = [
    `目标市场: ${o.marketplace}${o.isApparel ? '（服饰类,标题上限 125 字符）' : ''}`,
    `标题字符上限: ${o.titleLimit}`,
    `产品/品类: ${o.category}`,
    o.brand ? `品牌: ${o.brand}` : '品牌: （无,标题不强加品牌）',
    o.sellingPoints.length ? `卖点: ${o.sellingPoints.join('；')}` : '',
    o.productDetails ? `产品细节/规格: ${o.productDetails}` : '',
    o.competitorTitles.length ? `竞品标题(学习词汇与结构,勿抄袭):\n- ${o.competitorTitles.slice(0, 6).join('\n- ')}` : '',
    o.groundingText ? `\n${o.groundingText}` : '\n（无额外关键词/市场资料——基于品类常识撰写,但不要编造具体参数）',
    `\n请按上述规则,产出该市场语言的 listing。`,
  ];
  return lines.filter(Boolean).join('\n');
}

// ─────────────────────── 确定性校验 / 清洗 ───────────────────────

function byteLen(s: string): number {
  return Buffer.byteLength(s ?? '', 'utf8');
}
function oneLine(s: string): string {
  return String(s ?? '').replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

const STOPWORDS = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'with', 'of', 'in', 'to', 'on', 'by', '&', 'de', 'la', 'le', 'der', 'die', 'das', 'und', 'für', 'mit']);
const BANNED = ['best', '#1', 'no.1', 'no1', 'number one', 'top rated', 'guaranteed', 'guarantee', 'money-back', 'money back', 'satisfaction guaranteed', 'cure', 'cures', 'treat', 'treats', 'prevent', 'prevents', 'heal', 'heals', 'fda approved', 'fda-approved', 'antibacterial', 'anti-bacterial', 'prescription strength', 'sterilizing', 'eco-friendly'];

/** 标题词重复检查（同词含复数≤2 次）。返回超限的词。 */
function repeatViolations(title: string): Array<{ word: string; count: number }> {
  const counts = new Map<string, number>();
  for (const raw of title.toLowerCase().split(/[^a-z0-9äöüßéèàùçñ]+/i)) {
    const w = raw.trim();
    if (!w || STOPWORDS.has(w) || w.length < 2) continue;
    const norm = w.replace(/(es|s)$/i, ''); // 粗略归一复数
    const key = norm.length >= 2 ? norm : w;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries()).filter(([, c]) => c > 2).map(([word, count]) => ({ word, count }));
}

function scanBanned(text: string): string[] {
  // 两侧空格 → 真正的整词匹配（文本已用首尾空格包裹），避免 "treatment"→"treat"、"healthy"→"heal" 之类的子串误报。
  const t = ` ${text.toLowerCase()} `;
  return BANNED.filter((b) => t.includes(` ${b} `));
}

/** 后台词清洗：去标点/逗号、小写、去重、去品牌、压到 ≤249 bytes（按词边界截断）。 */
function cleanBackendTerms(raw: string, brand: string): { text: string; bytes: number; truncated: boolean } {
  const brandWords = new Set(brand.toLowerCase().split(/\s+/).filter(Boolean));
  const seen = new Set<string>();
  const words: string[] = [];
  for (const w of String(raw || '').toLowerCase().replace(/[",;.|/\\!?*()\[\]{}]+/g, ' ').split(/\s+/)) {
    const word = w.trim();
    if (!word || seen.has(word) || brandWords.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  let text = words.join(' ');
  let truncated = false;
  while (byteLen(text) > 249 && words.length) {
    words.pop();
    text = words.join(' ');
    truncated = true;
  }
  return { text, bytes: byteLen(text), truncated };
}

function validateListing(o: {
  title: string; titleLimit: number; bullets: string[]; backend: { text: string; bytes: number; truncated: boolean }; description: string; marketplace: string;
}) {
  const titleChars = o.title.length;
  const repeats = repeatViolations(o.title);
  const titleSpecial = (o.title.match(/[^\p{L}\p{N}\s\-:()'+.,/&]/gu) || []); // 允许 字母数字空格 - : ( ) ' + . , / &
  // 五点索引字节（前 1000 bytes 跨 5 条被索引）
  let cumBytes = 0;
  const bulletInfo = o.bullets.map((b) => {
    const bytes = byteLen(b);
    const indexedStart = cumBytes;
    cumBytes += bytes + 1;
    return { chars: b.length, bytes, fullyIndexed: indexedStart + bytes <= 1000, overLong: b.length > 250 };
  });
  const indexedBudgetUsed = Math.min(1000, cumBytes);
  const banned = Array.from(new Set([...scanBanned(o.title), ...o.bullets.flatMap(scanBanned), ...scanBanned(o.description)]));

  const pass =
    titleChars <= o.titleLimit &&
    repeats.length === 0 &&
    banned.length === 0 &&
    o.backend.bytes <= 249 &&
    o.bullets.every((b) => b.length > 0);

  return {
    pass,
    title: { chars: titleChars, limit: o.titleLimit, ok: titleChars <= o.titleLimit, repeatedWords: repeats, specialChars: Array.from(new Set(titleSpecial)) },
    bullets: { count: o.bullets.filter(Boolean).length, perBullet: bulletInfo, indexedBudgetUsedBytes: indexedBudgetUsed, indexNote: 'Amazon 仅索引 5 条五点合计前 1000 字节,务必把核心关键词放靠前' },
    backend: { bytes: o.backend.bytes, limit: 249, ok: o.backend.bytes <= 249, truncated: o.backend.truncated },
    descriptionChars: o.description.length,
    bannedTermsFound: banned,
    issues: [
      ...(titleChars > o.titleLimit ? [`标题超长 ${titleChars}/${o.titleLimit} 字符`] : []),
      ...(repeats.length ? [`标题重复词(>2): ${repeats.map((r) => `${r.word}×${r.count}`).join(', ')}`] : []),
      ...(banned.length ? [`含违禁/绝对化用语: ${banned.join(', ')}`] : []),
      ...(o.backend.truncated ? ['后台词超 249 bytes,已自动截断'] : []),
      ...bulletInfo.map((b, i) => ({ b, i })).filter((x) => x.b.overLong).map((x) => `第 ${x.i + 1} 条五点超 250 字符`),
    ],
  };
}
