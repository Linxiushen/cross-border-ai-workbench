import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StructuredOutputService } from '../../modules/structured/structured-output.service';
import { MCPRegistry } from '../mcp.registry';
import { assertPublicHttpUrl } from '../../common/ssrf-guard';

/** 从自由文本(如 "$29.99"、"￥199"、"USD 49.9") 抽第一个价格数值。 */
function parsePrice(text: any): number | null {
  const s = String(text ?? '');
  const m = s.match(/(\d[\d,]*\.?\d*)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * competitor_url_analyze —— 粘一个商品/竞品页面 URL，抓取并拆解(卖点/价格/材质/定位/可见短板)。
 *
 * 对独立站/Shopify/品牌站/博客/AliExpress 等可直接抓取的页面效果好；
 * Amazon 等强反爬站点常返回验证码/拦截页 → 诚实降级，建议改用浏览器工具或粘贴页面内容。
 * provenance=mixed：页面是真实抓取的，结构化拆解是 LLM 分析。
 */
const EXTRACT_SYSTEM =
  '你是竞品 listing 拆解专家。给你一个商品页面的正文文本，请客观抽取并分析(只基于文本，不编造未出现的数字/参数)：' +
  '产品名/品牌/价格(原样)、核心功能、卖点、目标人群、材质、定位(高/中/低端)、可见短板或可被差异化的点。用中文。';
const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    productName: { type: 'string' },
    brand: { type: 'string' },
    price: { type: 'string', description: '页面上出现的价格(原样，没有就留空)' },
    keyFeatures: { type: 'array', items: { type: 'string' } },
    sellingPoints: { type: 'array', items: { type: 'string' } },
    targetUser: { type: 'string' },
    materials: { type: 'string' },
    positioning: { type: 'string', description: '高端/中端/低端 及依据' },
    observedWeaknesses: { type: 'array', items: { type: 'string' }, description: '可被差异化攻击的点' },
    answer: { type: 'string', description: '针对用户问题的回答(若有问题)' },
    summary: { type: 'string', description: '一句话总结这个竞品' },
  },
  required: ['summary'],
} as const;

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class CompetitorUrlAnalyzeTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'competitor_url_analyze',
    description:
      '抓取一个商品/竞品页面 URL 并拆解(产品/品牌/价格/卖点/材质/定位/可被差异化的短板)。' +
      '适合独立站/Shopify/品牌站/AliExpress/博客等可抓取页面。⚠ Amazon 等强反爬站点常被拦截 → 会诚实告知并建议改用浏览器工具或粘贴页面内容。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '商品/竞品页面 URL' },
        question: { type: 'string', description: '可选：你具体想从这个竞品看什么' },
      },
      required: ['url'],
    },
    estimateCredits: () => 8,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const url = String(input?.url ?? '').trim();
    if (!url) return { output: { error: '请提供 url。' }, creditsCharged: 0, provenance: { source: 'mixed', confidence: 0.1, note: '无 URL。' } };
    try {
      assertPublicHttpUrl(url, 'competitor_url');
    } catch (e: any) {
      return { output: { error: `URL 不允许：${e?.message ?? e}` }, creditsCharged: 0, provenance: { source: 'mixed', confidence: 0.1, note: 'SSRF 守卫拒绝。' } };
    }

    let html = '';
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      const res = await fetch(url, {
        signal: ctrl.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8',
        },
      });
      clearTimeout(t);
      if (!res.ok) {
        return { output: { url, blocked: true, status: res.status, note: `抓取失败 HTTP ${res.status}。该站点可能反爬(尤其 Amazon)。请改用浏览器工具(browser_navigate→browser_snapshot)或把页面内容粘贴给我。` }, creditsCharged: 2, provenance: { source: 'mixed', confidence: 0.2, note: '抓取被拒。' } };
      }
      html = await res.text();
    } catch (e: any) {
      return { output: { url, blocked: true, note: `抓取异常：${e?.message ?? e}。请改用浏览器工具或粘贴页面内容。` }, creditsCharged: 2, provenance: { source: 'mixed', confidence: 0.2, note: '抓取异常。' } };
    }

    const text = stripHtml(html);
    // 反爬/验证码页识别：正文极短或含典型拦截标记
    const blockedMarkers = /captcha|robot check|are you a human|enter the characters|api-services-support|automated access|访问验证|人机验证|滑块/i;
    if (text.length < 600 || blockedMarkers.test(text)) {
      return {
        output: { url, blocked: true, extractedChars: text.length, note: '页面疑似反爬/验证码拦截(正文过短或含人机验证标记)。请改用浏览器工具(browser_navigate→browser_snapshot)抓取，或直接把 listing 文本粘贴给我分析。' },
        creditsCharged: 2,
        provenance: { source: 'mixed', confidence: 0.3, note: '疑似被反爬拦截，未拿到有效正文。' },
      };
    }

    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });
    if (!structured) return { output: { url, error: 'LLM 不可用，无法拆解。', textPreview: text.slice(0, 500) }, creditsCharged: 2, provenance: { source: 'mixed', confidence: 0.3, note: 'LLM 未接入。' } };

    const r = await structured.complete<any>({
      system: EXTRACT_SYSTEM,
      user: `页面 URL：${url}\n${input?.question ? `用户问题：${input.question}\n` : ''}\n页面正文(截断)：\n${text.slice(0, 12000)}`,
      schema: EXTRACT_SCHEMA as any,
      model: 'sonnet', tenantId: ctx.tenantId, userId: ctx.userId, reasonTag: 'competitor_url_analyze', maxRetries: 1,
    });
    if (!r.ok) return { output: { url, error: `拆解失败：${r.error}`, textPreview: text.slice(0, 500) }, creditsCharged: 3, provenance: { source: 'mixed', confidence: 0.3, note: '结构化拆解失败。' } };

    return {
      output: { url, ...r.data },
      artifacts: [{ kind: 'competitor_teardown' as any, data: { url, ...r.data } } as any],
      creditsCharged: 8,
      provenance: { source: 'mixed', confidence: 0.6, freshness: new Date().toISOString(), note: '页面为实时抓取的真实内容；结构化拆解为 LLM 分析(estimated)，价格/参数以页面原文为准、未编造。' },
    };
  }
}

/**
 * competitor_monitor —— 盯一个竞品页面的价格变化。复用 competitor_url_analyze 抓当前价，
 * 与 baseline_price 对比，给降价/涨价告警。配合 schedule_task 即可"每天盯竞品价、降价提醒"。
 */
@Injectable()
export class CompetitorMonitorTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'competitor_monitor',
    description:
      '监控一个竞品页面的价格：抓当前价并与 baseline_price(上次/你给的基准价)对比，给降价/涨价幅度与告警。' +
      '配合 schedule_task 可做"每天盯竞品价、降价就提醒"。Amazon 被反爬时会诚实降级。',
    avgDurationSec: 9, preferredTier: 'sonnet', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '竞品商品页面 URL' },
        baseline_price: { type: 'number', description: '基准价(上次记录的价格)；缺省则只返回当前价' },
        drop_alert_pct: { type: 'number', description: '降价多少%触发告警，默认 5' },
      },
      required: ['url'],
    },
    estimateCredits: () => 9,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const url = String(input?.url ?? '').trim();
    if (!url) return { output: { error: '请提供 url。' }, creditsCharged: 0, provenance: { source: 'mixed', confidence: 0.1, note: '无 URL。' } };
    const registry = this.moduleRef.get(MCPRegistry, { strict: false });
    const tool = registry?.get('competitor_url_analyze');
    if (!tool) return { output: { error: 'competitor_url_analyze 不可用。' }, creditsCharged: 0, provenance: { source: 'mixed', confidence: 0.2, note: '依赖工具缺失。' } };

    const r = await tool.execute({ url, question: '这个商品现在卖多少钱？只要价格。' }, ctx);
    const out: any = r.output ?? {};
    if (out.blocked) {
      return { output: { url, blocked: true, note: out.note ?? '页面被反爬拦截，拿不到当前价。可改用浏览器工具或粘贴页面。' }, creditsCharged: r.creditsCharged ?? 3, provenance: r.provenance ?? { source: 'mixed', confidence: 0.3, note: '被拦截。' } };
    }
    const current = parsePrice(out.price);
    const baseline = Number.isFinite(input?.baseline_price) ? Number(input.baseline_price) : null;
    const dropPct = Number.isFinite(input?.drop_alert_pct) ? Number(input.drop_alert_pct) : 5;
    let deltaPct: number | null = null, priceDropped = false, priceRose = false;
    if (current != null && baseline != null && baseline > 0) {
      deltaPct = Math.round(((current - baseline) / baseline) * 1000) / 10;
      priceDropped = deltaPct <= -dropPct;
      priceRose = deltaPct >= dropPct;
    }
    return {
      output: {
        url,
        currentPrice: current,
        currentPriceText: out.price ?? null,
        baselinePrice: baseline,
        deltaPct,
        alert: priceDropped ? 'price_drop' : priceRose ? 'price_rise' : 'stable',
        productName: out.productName,
        note:
          current == null
            ? '没能从页面解析出明确价格(可能是动态加载/被反爬)，建议改用浏览器工具或人工核对。'
            : baseline == null
              ? `当前价 ${out.price ?? current}。给我 baseline_price 我就能算涨跌；或用 schedule_task 让我每天盯。`
              : priceDropped
                ? `⚠ 竞品降价 ${Math.abs(deltaPct!)}%（${baseline}→${current}）—可考虑跟价/差异化应对。`
                : priceRose
                  ? `竞品涨价 ${deltaPct}%（${baseline}→${current}）—你或有提价/抢量空间。`
                  : `价格基本持平（${baseline}→${current}，${deltaPct}%）。`,
      },
      creditsCharged: r.creditsCharged ?? 9,
      provenance: { source: 'mixed', confidence: 0.6, freshness: new Date().toISOString(), note: '当前价来自实时抓取的页面;涨跌为与传入基准价的确定性对比。' },
    };
  }
}

export const COMPETITOR_URL_TOOLS = [CompetitorUrlAnalyzeTool, CompetitorMonitorTool];
