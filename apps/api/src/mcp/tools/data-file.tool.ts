import { Injectable, Logger } from '@nestjs/common';
import * as Papa from 'papaparse';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { PrismaService } from '../../common/prisma.service';
import { assertPublicHttpUrl } from '../../common/ssrf-guard';
import { parseXlsx, spreadsheetFormat } from './data-file.util';

/**
 * data_file_analyze —— "把你自己的数据带进来"。
 *
 * 跨境电商运营手里全是表格：亚马逊后台业务报告/广告报表/评论导出/库存表/采购报价…
 * 本工具让对话框能**直接吃用户的真实数据文件**(CSV/Excel/TSV，或粘贴的 CSV 文本，或公网 URL)：
 *   下载→解析→**自动识别报表类型**(销售/广告/评论/库存/关键词)→**确定性聚合**(总额/ACOS/均分/低库存…)
 *   →给摘要 + 建议下一步该用哪个分析工具。
 *
 * 这填上了项目最大的诚实缺口：以前很多结论"需要 SP-API"，现在用户上传真实报表就能真分析。
 * 数据诚实：解析与聚合是确定性的(provenance=real)，只反映文件里的真实数字，不编造。
 * 隐私：按列名识别 PII 列(姓名/邮箱/电话/地址/收件人)→样本里脱敏、且不参与聚合。
 */

const PII_COL = /name|姓名|buyer|customer|收件|recipient|email|邮箱|e-?mail|phone|电话|mobile|手机|tel|address|地址|street|住址|zip|邮编|postal/i;

const KIND_RULES: Array<{ kind: string; re: RegExp; suggest: string[] }> = [
  { kind: 'ads', re: /campaign|广告|ad group|impression|曝光|clicks?|点击|spend|花费|acos|tacos|cpc|sponsored/i, suggest: ['tacos_analyzer', 'ppc_campaign_diagnosis', 'negative_keyword_recommender'] },
  { kind: 'sales', re: /order|订单|sales|销售|revenue|营收|amount|gmv|units? ordered|销量|qty|quantity|数量|asin|sku/i, suggest: ['sku_profit_explain', 'fba_profit_calculator', 'bsr_sales_estimator'] },
  { kind: 'reviews', re: /review|评论|rating|评分|star|星级|comment|留言|feedback|reviewer/i, suggest: ['voc_tag', 'review_response_writer'] },
  { kind: 'inventory', re: /stock|库存|inventory|available|可售|on.?hand|在仓|fba.?inventory|sellable|days of/i, suggest: ['inventory_health_score', 'inventory_reorder_point'] },
  { kind: 'keywords', re: /keyword|关键词|search.?term|搜索词|search.?volume|搜索量|abа9|rank/i, suggest: ['keyword_priority_matrix', 'keyword_coverage_audit'] },
];

function toNum(v: any): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/[$€£¥,%\s]/g, '').replace(/[,，]/g, '');
  if (s === '' || s === '-') return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function lc(s: any): string { return String(s ?? '').toLowerCase(); }

@Injectable()
export class DataFileAnalyzeTool implements MCPTool {
  private readonly logger = new Logger(DataFileAnalyzeTool.name);
  constructor(private readonly prisma: PrismaService) {}

  readonly definition: MCPToolDefinition = {
    name: 'data_file_analyze',
    description:
      '分析用户自己的数据文件/表格(CSV/Excel/TSV)。三种来源任选其一：asset_id(已上传文件)、url(公网文件地址)、csv_text(直接粘贴的 CSV 文本)。' +
      '会解析→自动识别报表类型(销售/广告/评论/库存/关键词)→确定性聚合(总销售额/总花费与 ACOS/均分/低库存数等)→给摘要 + 列画像 + 样本 + 建议下一步工具。' +
      '**用于"帮我分析这份后台报表/广告报表/评论导出/库存表/这批数据"**。数字全部来自文件真实内容(不编造)，PII 列自动脱敏。',
    avgDurationSec: 4,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        asset_id: { type: 'string', description: '已上传文件的 asset id(三选一)' },
        url: { type: 'string', description: '公网可访问的文件 URL(三选一)' },
        csv_text: { type: 'string', description: '直接粘贴的 CSV/TSV 文本(三选一)' },
        sheet: { type: 'string', description: 'Excel 工作表名(可选，默认第一个)' },
        question: { type: 'string', description: '可选：你想从这份数据里看什么' },
        max_rows: { type: 'number', description: '最多解析行数(默认 100000)' },
      },
    },
    estimateCredits: () => 4,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const maxRows = Math.max(1, Math.min(Number(input?.max_rows) || 100000, 200000));
    let rows: Record<string, any>[] = [];
    let headers: string[] = [];
    let fileLabel = '';

    try {
      if (typeof input?.csv_text === 'string' && input.csv_text.trim()) {
        fileLabel = '(pasted text)';
        ({ rows, headers } = this.parseDelimited(input.csv_text));
      } else {
        // 解析来源：asset_id 或 url
        let url: string | undefined;
        let mime = '';
        if (input?.asset_id) {
          const asset = await this.prisma.asset.findUnique({ where: { id: String(input.asset_id) } });
          if (!asset || asset.tenantId !== ctx.tenantId) throw new Error('找不到该文件或无权访问(asset_id 不属于当前租户)。');
          url = asset.cdnUrl ?? asset.storageUrl ?? undefined;
          mime = String((asset as any).mimeType ?? '');
          fileLabel = (asset as any).fileName ?? (asset as any).filename ?? input.asset_id;
        } else if (input?.url) {
          assertPublicHttpUrl(String(input.url), 'data_file url'); // SSRF 守卫
          url = String(input.url);
          fileLabel = url.split('/').pop() || url;
        } else {
          return { output: { error: '请提供 asset_id / url / csv_text 三者之一。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '无输入。' } };
        }
        if (!url) throw new Error('该文件没有可下载地址。');
        const format = spreadsheetFormat(fileLabel, url, mime);
        if (format === 'unsupported') throw new Error('暂不支持 .xls/.xlsm/.ods 表格，请转换为 .xlsx 或 CSV。');
        const buf = await this.download(url);
        if (format === 'xlsx') {
          ({ rows, headers } = await parseXlsx(buf, input?.sheet));
        } else {
          ({ rows, headers } = this.parseDelimited(buf.toString('utf8')));
        }
      }
    } catch (e: any) {
      return { output: { error: `解析失败：${e?.message ?? e}` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '文件解析未成功。' } };
    }

    if (!headers.length || !rows.length) {
      return { output: { error: '文件为空或没有表头，无法分析。', headers, rowCount: rows.length }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '空文件。' } };
    }

    const truncated = rows.length > maxRows;
    if (truncated) rows = rows.slice(0, maxRows);

    // 列画像（PII 列脱敏、不聚合）
    const columns = headers.map((h) => this.profileColumn(h, rows));

    // 报表类型识别
    const headerBlob = headers.join(' ').toLowerCase();
    const detected = KIND_RULES.find((r) => r.re.test(headerBlob));
    const kind = detected?.kind ?? 'generic';

    // 类型相关确定性聚合
    const kindSummary = this.summarize(kind, headers, rows, columns);

    // 脱敏后的样本（前 5 行）
    const piiCols = new Set(headers.filter((h) => PII_COL.test(h)));
    const sample = rows.slice(0, 5).map((r) => {
      const o: Record<string, any> = {};
      for (const h of headers) o[h] = piiCols.has(h) ? '[已脱敏]' : r[h];
      return o;
    });

    return {
      output: {
        file: fileLabel,
        detectedKind: kind,
        rowCount: rows.length,
        truncated,
        columnCount: headers.length,
        columns,
        kindSummary,
        suggestedTools: detected?.suggest ?? [],
        sample,
        piiRedactedColumns: [...piiCols],
        note:
          `已解析 ${rows.length} 行 × ${headers.length} 列，识别为「${kind}」类报表。` +
          (detected ? `可用 ${detected.suggest.join(' / ')} 做进一步分析。` : '通用表格，已给列画像与数值统计。') +
          (truncated ? ` ⚠ 超过 ${maxRows} 行已截断。` : ''),
      },
      creditsCharged: 4,
      // 真实数据的确定性解析/聚合——provenance=real(这正是项目一直缺的"用真实数据")。
      provenance: { source: 'real', confidence: 1, freshness: new Date().toISOString(), note: '对用户提供的真实数据文件做确定性解析与聚合，数字逐一来自文件内容，未编造。' },
    };
  }

  // ───────────────────── 解析 ─────────────────────
  private parseDelimited(text: string): { rows: Record<string, any>[]; headers: string[] } {
    const r = Papa.parse<Record<string, any>>(text, { header: true, skipEmptyLines: 'greedy', dynamicTyping: false, transformHeader: (h) => h.trim() });
    const rows = (r.data || []).filter((x) => x && typeof x === 'object');
    const headers = (r.meta?.fields || (rows[0] ? Object.keys(rows[0]) : [])).filter(Boolean);
    return { rows, headers };
  }
  private async download(url: string): Promise<Buffer> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
      const ab = await res.arrayBuffer();
      if (ab.byteLength > 50 * 1024 * 1024) throw new Error('文件超过 50MB 上限。');
      return Buffer.from(ab);
    } finally {
      clearTimeout(t);
    }
  }

  // ───────────────────── 列画像 ─────────────────────
  private profileColumn(h: string, rows: Record<string, any>[]): any {
    if (PII_COL.test(h)) return { name: h, type: 'pii', note: 'PII 列(已脱敏，不参与统计)' };
    const vals = rows.map((r) => r[h]).filter((v) => v !== null && v !== undefined && v !== '');
    const nums = vals.map(toNum).filter((n): n is number => n != null);
    const numericRatio = vals.length ? nums.length / vals.length : 0;
    if (numericRatio >= 0.7 && nums.length > 0) {
      const sum = nums.reduce((a, b) => a + b, 0);
      return { name: h, type: 'numeric', count: nums.length, sum: round2(sum), avg: round2(sum / nums.length), min: round2(Math.min(...nums)), max: round2(Math.max(...nums)) };
    }
    // 类别列：top 3 取值
    const freq: Record<string, number> = {};
    for (const v of vals) { const k = String(v).slice(0, 40); freq[k] = (freq[k] || 0) + 1; }
    const top = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([value, count]) => ({ value, count }));
    return { name: h, type: 'categorical', distinct: Object.keys(freq).length, top };
  }

  // ───────────────────── 类型聚合 ─────────────────────
  private colByRe(headers: string[], re: RegExp): string | undefined {
    return headers.find((h) => re.test(lc(h)));
  }
  private sumCol(rows: Record<string, any>[], col?: string): number {
    if (!col) return 0;
    return round2(rows.reduce((a, r) => a + (toNum(r[col]) ?? 0), 0));
  }
  private summarize(kind: string, headers: string[], rows: Record<string, any>[], columns: any[]): any {
    if (kind === 'ads') {
      const spendC = this.colByRe(headers, /spend|花费|cost|广告费/);
      const salesC = this.colByRe(headers, /(ad )?sales|销售额|attributed sales|广告销售/);
      const clicksC = this.colByRe(headers, /clicks?|点击/);
      const impC = this.colByRe(headers, /impression|曝光/);
      const campC = this.colByRe(headers, /campaign|广告活动|活动名/);
      const spend = this.sumCol(rows, spendC), sales = this.sumCol(rows, salesC);
      const out: any = { totalSpend: spend, totalAdSales: sales, overallAcosPct: sales > 0 ? round2((spend / sales) * 100) : null, totalClicks: this.sumCol(rows, clicksC), totalImpressions: this.sumCol(rows, impC) };
      if (campC && spendC) {
        const byCamp: Record<string, { spend: number; sales: number }> = {};
        for (const r of rows) { const k = String(r[campC] ?? '?'); (byCamp[k] ??= { spend: 0, sales: 0 }); byCamp[k].spend += toNum(r[spendC]) ?? 0; byCamp[k].sales += salesC ? toNum(r[salesC]) ?? 0 : 0; }
        out.topSpendCampaigns = Object.entries(byCamp).sort((a, b) => b[1].spend - a[1].spend).slice(0, 5).map(([name, v]) => ({ name, spend: round2(v.spend), acosPct: v.sales > 0 ? round2((v.spend / v.sales) * 100) : null }));
        out.moneyLosersOver50Acos = out.topSpendCampaigns.filter((c: any) => c.acosPct == null || c.acosPct > 50).length;
      }
      return out;
    }
    if (kind === 'sales') {
      const unitsC = this.colByRe(headers, /units? (ordered|sold)|销量|数量|qty|quantity/);
      const revC = this.colByRe(headers, /sales|revenue|营收|amount|gmv|销售额|金额/);
      const skuC = this.colByRe(headers, /sku|asin|商品|product/);
      const out: any = { totalUnits: this.sumCol(rows, unitsC), totalRevenue: this.sumCol(rows, revC), distinctSkus: skuC ? new Set(rows.map((r) => r[skuC])).size : null };
      if (skuC && revC) {
        const bySku: Record<string, number> = {};
        for (const r of rows) { const k = String(r[skuC] ?? '?'); bySku[k] = (bySku[k] || 0) + (toNum(r[revC]) ?? 0); }
        out.topSkusByRevenue = Object.entries(bySku).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([sku, rev]) => ({ sku, revenue: round2(rev) }));
      }
      return out;
    }
    if (kind === 'reviews') {
      const ratingC = this.colByRe(headers, /rating|评分|star|星/);
      const ratings = ratingC ? rows.map((r) => toNum(r[ratingC])).filter((n): n is number => n != null) : [];
      const dist: Record<string, number> = {};
      for (const x of ratings) { const k = String(Math.round(x)); dist[k] = (dist[k] || 0) + 1; }
      return { reviewCount: rows.length, avgRating: ratings.length ? round2(ratings.reduce((a, b) => a + b, 0) / ratings.length) : null, ratingDistribution: dist, hint: '可把评论文本列用 voc_tag 做方面级情感打标 + 痛点优先级。' };
    }
    if (kind === 'inventory') {
      const stockC = this.colByRe(headers, /available|可售|on.?hand|在仓|sellable|quantity|库存数/);
      const skuC = this.colByRe(headers, /sku|asin/);
      const stocks = stockC ? rows.map((r) => toNum(r[stockC])).filter((n): n is number => n != null) : [];
      return { skuCount: skuC ? new Set(rows.map((r) => r[skuC])).size : rows.length, totalUnitsOnHand: round2(stocks.reduce((a, b) => a + b, 0)), zeroOrLowStockSkus: stocks.filter((s) => s <= 5).length, hint: '可对单个 SKU 用 inventory_health_score 看可售天数/断货风险。' };
    }
    // generic：返回数值列总览
    return { numericColumns: columns.filter((c) => c.type === 'numeric').map((c) => ({ name: c.name, sum: c.sum, avg: c.avg })) };
  }
}

export const DATA_FILE_TOOLS = [DataFileAnalyzeTool];
