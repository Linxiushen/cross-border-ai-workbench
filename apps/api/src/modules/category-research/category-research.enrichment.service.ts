import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import { BrowserSessionService } from '../browser/browser-session.service';
import { CATEGORY_DATA_SOURCE, CategoryDataSource } from './sources/category-data-source';
import { getTagSchema, TagSchema } from './tag-schemas';

const DASHSCOPE_BASE = () => process.env.DASHSCOPE_BASE_URL?.trim() || 'https://dashscope.aliyuncs.com/api/v1';
const DASHSCOPE_KEY = () => process.env.DASHSCOPE_API_KEY?.trim() || process.env.QWEN_API_KEY?.trim() || '';
/** 每条富化(浏览器抓页 + Qwen-VL 读图 + LLM 抽取)的 credit 成本,可用 env 覆盖 */
const CR_ENRICH_CREDITS = Math.max(0, Number(process.env.CR_ENRICH_CREDITS || 8));

/**
 * 标签富化 (Enrichment) —— 对应文档第 2 点的「标签化处理」。
 *
 *  Round 1：数据源(卖家精灵)若能返回产品属性 → 直接映射(确定性,零成本)。
 *  Round 2：缺失的物理属性 → **打开亚马逊详情页(浏览器)+ 看主图(Qwen-VL)+ LLM 结构化抽取**,
 *           按品类 schema 的维度与取值枚举填补空白标签位。
 *
 * 设计:幂等(只处理 tagStatus=pending)、可断点续跑(每次处理 limit 条,re-call 直到清零)、
 *      逐条顺序(共用一个浏览器会话,避免并发抢页 + 被亚马逊限流)、低置信度留人工校验位。
 *
 * ⚠️ 生产注意:亚马逊反爬重,Round2 走浏览器时务必用**远程无头浏览器**(BROWSER_CDP_URL),
 *   见 [[browser-automation]];能用数据源属性就别爬。
 */
@Injectable()
export class CategoryResearchEnrichmentService {
  private readonly logger = new Logger(CategoryResearchEnrichmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly browser?: BrowserSessionService,
    @Optional() private readonly billing?: BillingService,
    @Optional() @Inject(CATEGORY_DATA_SOURCE) private readonly source?: CategoryDataSource,
  ) {}

  /**
   * 处理一个项目最多 limit 条待富化记录(bounded 并发);返回进度。编排器会循环调用直到 remaining=0。
   *  - **原子认领**:pending → processing,防止并发/重试重复处理同一条;
   *  - **bounded 并发**:concurrency 个 worker,各自独立浏览器会话(避免抢页);
   *  - 单条失败不影响其余(标 failed + needsReview)。
   */
  async enrich(
    projectId: string,
    tenantId: string,
    limit = 20,
    concurrency = 3,
  ): Promise<{ processed: number; enriched: number; needsReview: number; remaining: number; paused?: boolean }> {
    const project = await this.prisma.categoryResearchProject.findUnique({ where: { id: projectId } });
    if (!project) throw new Error('project not found');
    const schema = getTagSchema(project.tagSchema);
    const conc = Math.max(1, Math.min(concurrency, 6));

    // 余额不足 → 暂停(不认领任何记录),编排器据此把项目置 paused
    if (this.billing && CR_ENRICH_CREDITS > 0) {
      const balance = await this.billing.getBalance(tenantId).catch(() => Infinity);
      if (balance < CR_ENRICH_CREDITS) {
        const remaining = await this.prisma.categoryResearchRecord.count({ where: { projectId, tagStatus: 'pending' } });
        this.logger.warn(`enrich paused project=${projectId}: balance ${balance} < ${CR_ENRICH_CREDITS}/条`);
        return { processed: 0, enriched: 0, needsReview: 0, remaining, paused: true };
      }
    }

    // 原子认领:pending → processing
    const toClaim = await this.prisma.categoryResearchRecord.findMany({
      where: { projectId, tagStatus: 'pending' },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: Math.max(1, Math.min(limit, 100)),
    });
    if (!toClaim.length) return { processed: 0, enriched: 0, needsReview: 0, remaining: 0 };
    const ids = toClaim.map((r) => r.id);
    await this.prisma.categoryResearchRecord.updateMany({ where: { id: { in: ids }, tagStatus: 'pending' }, data: { tagStatus: 'processing' } });
    const claimed = await this.prisma.categoryResearchRecord.findMany({ where: { id: { in: ids } } });

    let enriched = 0;
    let needsReview = 0;
    try {
      await runWorkerPool(claimed, conc, async (rec, workerIdx) => {
        const sessionId = `cr-${projectId}-w${workerIdx}`;
        try {
          const { tags, source, confidence } = await this.enrichOne(project.marketplace, tenantId, sessionId, schema, {
            asin: rec.asin,
            title: rec.title,
            detailUrl: rec.detailUrl,
            imageUrl: rec.imageUrl,
          });
          const filled = schema.dimensions.filter((d) => tags[d.key] != null && tags[d.key] !== '').length;
          const review = confidence < 0.6;
          await this.prisma.categoryResearchRecord.update({
            where: { id: rec.id },
            data: {
              tags: tags as any,
              tagStatus: filled > 0 ? 'enriched' : 'failed',
              tagConfidence: confidence,
              enrichSource: source,
              needsReview: review,
            },
          });
          if (filled > 0) enriched++;
          if (review) needsReview++;
          // 计费:成功富化一条扣一次(幂等 refId=记录 id,重跑不重复扣)
          if (filled > 0 && this.billing && CR_ENRICH_CREDITS > 0) {
            await this.billing
              .chargeUsage({ tenantId, userId: project.userId, credits: CR_ENRICH_CREDITS, refType: 'category_research_enrich', refId: rec.id, metadata: { projectId, asin: rec.asin } })
              .catch((e) => this.logger.warn(`charge failed asin=${rec.asin}: ${e?.message ?? e}`));
          }
        } catch (e: any) {
          this.logger.warn(`enrich asin=${rec.asin} failed: ${e?.message ?? e}`);
          await this.prisma.categoryResearchRecord
            .update({ where: { id: rec.id }, data: { tagStatus: 'failed', needsReview: true } })
            .catch(() => {});
        }
      });
    } finally {
      for (let w = 0; w < conc; w++) {
        if (this.browser) await this.browser.closeFor(tenantId, `cr-${projectId}-w${w}`).catch(() => {});
      }
    }

    const remaining = await this.prisma.categoryResearchRecord.count({ where: { projectId, tagStatus: 'pending' } });
    return { processed: claimed.length, enriched, needsReview, remaining };
  }

  private async enrichOne(
    marketplace: string,
    tenantId: string,
    sessionId: string,
    schema: TagSchema,
    rec: { asin: string; title: string | null; detailUrl: string | null; imageUrl: string | null },
  ): Promise<{ tags: Record<string, any>; source: string; confidence: number }> {
    let tags: Record<string, any> = {};
    const sources: string[] = [];

    // ── Round 1：数据源产品详情(若支持)
    if (this.source?.fetchProductDetail && this.source.isConfigured()) {
      const detail = await this.source.fetchProductDetail(rec.asin, marketplace).catch(() => null);
      if (detail) {
        tags = this.mapSourceAttributes(schema, detail);
        sources.push('sellersprite');
      }
    }

    // ── Round 2：缺失维度 → 浏览器抓页 + Qwen-VL 读图 + LLM 抽取
    const missing = schema.dimensions.filter((d) => tags[d.key] == null);
    if (missing.length) {
      let pageText = '';
      if (rec.detailUrl && this.browser) {
        pageText = await this.scrapePage(tenantId, sessionId, rec.detailUrl).catch(() => '');
        if (pageText) sources.push('browser');
      }
      let visionText = '';
      if (rec.imageUrl) {
        visionText = await this.analyzeImage(rec.imageUrl, schema).catch(() => '');
        if (visionText) sources.push('vision');
      }
      if (pageText || visionText) {
        const extracted = await this.llmExtract(schema, rec.title ?? '', pageText, visionText).catch(() => null);
        if (extracted) {
          // 已有(数据源)的标签优先,LLM 只补空位
          for (const d of schema.dimensions) {
            if (tags[d.key] == null && extracted[d.key] != null) tags[d.key] = extracted[d.key];
          }
        }
      }
    }

    const filled = schema.dimensions.filter((d) => tags[d.key] != null && tags[d.key] !== '').length;
    const confidence = schema.dimensions.length ? +(filled / schema.dimensions.length).toFixed(2) : 0;
    return { tags, source: sources.join('+') || 'none', confidence };
  }

  /** 数据源返回的属性按 schema 维度对齐(键名容错) */
  private mapSourceAttributes(schema: TagSchema, detail: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = {};
    for (const d of schema.dimensions) {
      const v = detail[d.key] ?? detail[d.label] ?? detail[d.key.toLowerCase()];
      if (v != null && v !== '') out[d.key] = v;
    }
    return out;
  }

  /** 浏览器打开详情页,取标题 + 可见正文(给 LLM 抽取用) */
  private async scrapePage(tenantId: string, sessionId: string, url: string): Promise<string> {
    if (!this.browser) return '';
    this.browser.assertUrlAllowed(url);
    const s = await this.browser.getOrCreate(tenantId, sessionId);
    await s.page.goto(url, { waitUntil: 'domcontentloaded' });
    await s.page.waitForTimeout(800);
    const snap = await this.browser.snapshot(s.page, 0); // 不需要可交互元素,只要文本
    return `${snap.title}\n${snap.text}`.slice(0, 6000);
  }

  /** Qwen-VL 看主图,描述出 schema 里"看图能判断"的维度 */
  private async analyzeImage(imageUrl: string, schema: TagSchema): Promise<string> {
    const key = DASHSCOPE_KEY();
    if (!key) return '';
    const visualDims = schema.dimensions
      .filter((d) => ['style', 'color', 'drawerCount', 'drawerLayout', 'productType', 'material', 'features'].includes(d.key))
      .map((d) => d.label)
      .join('、');
    const model = process.env.QWEN_VL_MODEL?.trim() || 'qwen-vl-max';
    const body = JSON.stringify({
      model,
      input: {
        messages: [
          {
            role: 'user',
            content: [
              { image: imageUrl },
              { text: `这是一件家具(${schema.label})的商品主图。请客观描述以下可从图中判断的属性:${visualDims}。只描述能看清的,看不清就说"不确定",不要编造。` },
            ],
          },
        ],
      },
      parameters: {},
    });
    const data: any = await withRetry(async () => {
      const res = await fetch(`${DASHSCOPE_BASE()}/services/aigc/multimodal-generation/generation`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body,
      });
      if (!res.ok) throw new Error(`Qwen-VL HTTP ${res.status}`);
      return res.json();
    }).catch(() => null);
    if (!data) return '';
    const content = data?.output?.choices?.[0]?.message?.content;
    if (Array.isArray(content)) return content.map((c: any) => c?.text ?? '').join('').trim();
    return typeof data?.output?.text === 'string' ? data.output.text.trim() : '';
  }

  /** LLM 把(标题 + 页面文本 + 图像分析)结构化成 schema 标签 JSON */
  private async llmExtract(
    schema: TagSchema,
    title: string,
    pageText: string,
    visionText: string,
  ): Promise<Record<string, any> | null> {
    const key = DASHSCOPE_KEY();
    if (!key) return null;
    const spec = schema.dimensions
      .map((d) => {
        const allowed = d.enum ? ` 取值只能从[${d.enum.join(', ')}]里选` : '';
        const t = d.type === 'list' ? '数组(可多选)' : d.type === 'number' ? '数字' : '字符串';
        return `- ${d.key} (${d.label}, ${t}${d.unit ? ',单位' + d.unit : ''})${allowed}`;
      })
      .join('\n');
    const prompt =
      `你是亚马逊商品属性抽取器。根据下面的【标题/页面文本/图像分析】,抽取这些属性,输出**严格 JSON**(只有这些键),` +
      `**未知或不确定的填 null,绝不编造**。enum 维度必须用给定取值之一。\n\n维度:\n${spec}\n\n` +
      `【标题】${title}\n【页面文本】${pageText.slice(0, 4000)}\n【图像分析】${visionText.slice(0, 1500)}\n\n只输出 JSON,不要解释。`;
    const model = process.env.QWEN_MODEL?.trim() || 'qwen-max';
    const reqBody = JSON.stringify({
      model,
      input: { messages: [{ role: 'user', content: prompt }] },
      parameters: { result_format: 'message' },
    });
    const data: any = await withRetry(async () => {
      const res = await fetch(`${DASHSCOPE_BASE()}/services/aigc/text-generation/generation`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: reqBody,
      });
      if (!res.ok) throw new Error(`Qwen HTTP ${res.status}`);
      return res.json();
    }).catch(() => null);
    if (!data) return null;
    const text: string = data?.output?.choices?.[0]?.message?.content ?? data?.output?.text ?? '';
    return parseJsonLoose(text);
  }
}

/** 简单 worker pool:concurrency 个 worker 从同一队列拉取,各自带固定 workerIdx(用于复用浏览器会话) */
async function runWorkerPool<T>(items: T[], concurrency: number, fn: (item: T, workerIdx: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (workerIdx: number) => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i], workerIdx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, (_v, w) => worker(w)));
}

/** 外部调用重试(指数退避);全失败抛最后一个错 */
async function withRetry<T>(fn: () => Promise<T>, tries = 2, baseMs = 600): Promise<T> {
  let last: any;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, baseMs * (i + 1)));
    }
  }
  throw last;
}

/** 从 LLM 文本里抠出 JSON(容忍 ```json 代码块 / 前后噪音) */
function parseJsonLoose(text: string): Record<string, any> | null {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}
