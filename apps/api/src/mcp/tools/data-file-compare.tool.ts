import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { PrismaService } from '../../common/prisma.service';
import { resolveAndParse, toNum, round2, DataSource } from './data-file.util';

/**
 * data_file_compare —— 两份报表对比 + 变化归因（本月 vs 上月 / A vs B）。
 *
 * 按 key(SKU/ASIN/广告活动/关键词…) 对齐两份表，逐指标算增减(绝对值+百分比)，
 * 给：总量变化、涨得最多/掉得最多的 TOP、新增/消失的 key。确定性计算，数字来自文件(provenance=real)。
 */
function numericHeaders(rows: Record<string, any>[], headers: string[]): string[] {
  return headers.filter((h) => {
    const vals = rows.map((r) => r[h]).filter((v) => v !== null && v !== undefined && v !== '');
    if (!vals.length) return false;
    const nums = vals.filter((v) => toNum(v) != null);
    return nums.length / vals.length >= 0.7;
  });
}

@Injectable()
export class DataFileCompareTool implements MCPTool {
  constructor(private readonly prisma: PrismaService) {}

  readonly definition: MCPToolDefinition = {
    name: 'data_file_compare',
    description:
      '对比两份数据报表并做变化归因(如 本月 vs 上月 的广告/销售报表)。两个来源 a 和 b 各传 asset_id/url/csv_text 之一。' +
      '按 key(SKU/ASIN/广告活动/关键词，自动识别或用 key_column 指定)对齐，逐指标算增减(绝对+百分比)，给：总量变化、涨最多/掉最多 TOP、新增/消失的 key。' +
      '用于"帮我对比这两份报表/这个月和上个月有什么变化/哪些 SKU 掉得最厉害"。数字全部来自文件、不编造。',
    avgDurationSec: 5,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        a: { type: 'object', description: '报表A(较早/基准)：{asset_id|url|csv_text, sheet?}', properties: { asset_id: { type: 'string' }, url: { type: 'string' }, csv_text: { type: 'string' }, sheet: { type: 'string' } } },
        b: { type: 'object', description: '报表B(较新/对比)：{asset_id|url|csv_text, sheet?}', properties: { asset_id: { type: 'string' }, url: { type: 'string' }, csv_text: { type: 'string' }, sheet: { type: 'string' } } },
        key_column: { type: 'string', description: '对齐用的 key 列名(可选，默认自动识别 SKU/ASIN/活动/关键词)' },
        metric_columns: { type: 'array', items: { type: 'string' }, description: '要对比的指标列(可选，默认两表共有的数值列)' },
        label_a: { type: 'string', description: 'A 的标签，如"上月"(可选)' },
        label_b: { type: 'string', description: 'B 的标签，如"本月"(可选)' },
      },
      required: ['a', 'b'],
    },
    estimateCredits: () => 5,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    let A, B;
    try {
      A = await resolveAndParse((input?.a ?? {}) as DataSource, ctx.tenantId, this.prisma);
      B = await resolveAndParse((input?.b ?? {}) as DataSource, ctx.tenantId, this.prisma);
    } catch (e: any) {
      return { output: { error: `解析失败：${e?.message ?? e}` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '文件解析未成功。' } };
    }
    if (!A.headers.length || !B.headers.length) {
      return { output: { error: '有一份文件为空或无表头。' }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '空文件。' } };
    }
    const labelA = String(input?.label_a ?? 'A');
    const labelB = String(input?.label_b ?? 'B');

    // key 列：指定 → 自动(SKU/ASIN/活动/关键词) → 共有的首个非数值列
    const common = A.headers.filter((h) => B.headers.includes(h));
    let keyCol = input?.key_column && common.includes(input.key_column) ? input.key_column : undefined;
    if (!keyCol) keyCol = common.find((h) => /sku|asin|campaign|广告活动|活动名|keyword|关键词|product|商品/i.test(h));
    const numA = new Set(numericHeaders(A.rows, A.headers));
    if (!keyCol) keyCol = common.find((h) => !numA.has(h));
    if (!keyCol) return { output: { error: '两表没有可用于对齐的共同 key 列(SKU/活动/关键词等)。' }, creditsCharged: 2, provenance: { source: 'real', confidence: 1, note: '无共同 key。' } };

    // 指标列：指定 → 两表共有的数值列
    const numB = new Set(numericHeaders(B.rows, B.headers));
    let metrics: string[] = Array.isArray(input?.metric_columns) && input.metric_columns.length
      ? input.metric_columns.filter((m: string) => common.includes(m))
      : common.filter((h) => h !== keyCol && numA.has(h) && numB.has(h));
    metrics = metrics.slice(0, 8);
    if (!metrics.length) return { output: { error: '两表没有共同的数值指标列可对比。' }, creditsCharged: 2, provenance: { source: 'real', confidence: 1, note: '无共同指标。' } };

    // 按 key 聚合每个指标
    const agg = (rows: Record<string, any>[]) => {
      const m = new Map<string, Record<string, number>>();
      for (const r of rows) {
        const k = String(r[keyCol] ?? '').trim();
        if (!k) continue;
        const cur = m.get(k) ?? {};
        for (const met of metrics) cur[met] = (cur[met] ?? 0) + (toNum(r[met]) ?? 0);
        m.set(k, cur);
      }
      return m;
    };
    const mapA = agg(A.rows), mapB = agg(B.rows);
    const allKeys = new Set([...mapA.keys(), ...mapB.keys()]);
    const primary = metrics.find((m) => /sales|revenue|销售|营收|spend|花费|amount|gmv|units|销量/i.test(m)) ?? metrics[0];

    const rowsOut: Array<{ key: string; deltas: Record<string, any>; primaryDelta: number; isNew: boolean; dropped: boolean }> = [];
    const totals: Record<string, { a: number; b: number }> = {};
    for (const met of metrics) totals[met] = { a: 0, b: 0 };

    for (const k of allKeys) {
      const a = mapA.get(k), b = mapB.get(k);
      const deltas: Record<string, any> = {};
      for (const met of metrics) {
        const av = a?.[met] ?? 0, bv = b?.[met] ?? 0;
        totals[met].a += av; totals[met].b += bv;
        deltas[met] = { a: round2(av), b: round2(bv), delta: round2(bv - av), deltaPct: av !== 0 ? round2(((bv - av) / Math.abs(av)) * 100) : null };
      }
      rowsOut.push({ key: k, deltas, primaryDelta: round2((b?.[primary] ?? 0) - (a?.[primary] ?? 0)), isNew: !a && !!b, dropped: !!a && !b });
    }

    const sortedByPrimary = [...rowsOut].sort((x, y) => y.primaryDelta - x.primaryDelta);
    const slim = (r: any) => ({ key: r.key, [primary]: r.deltas[primary], isNew: r.isNew || undefined, dropped: r.dropped || undefined });

    return {
      output: {
        keyColumn: keyCol,
        metrics,
        primaryMetric: primary,
        labelA, labelB,
        rowsCompared: allKeys.size,
        totals: Object.fromEntries(metrics.map((m) => [m, { [labelA]: round2(totals[m].a), [labelB]: round2(totals[m].b), delta: round2(totals[m].b - totals[m].a), deltaPct: totals[m].a !== 0 ? round2(((totals[m].b - totals[m].a) / Math.abs(totals[m].a)) * 100) : null }])),
        topGainers: sortedByPrimary.filter((r) => r.primaryDelta > 0).slice(0, 8).map(slim),
        topLosers: sortedByPrimary.filter((r) => r.primaryDelta < 0).slice(-8).reverse().map(slim),
        newKeys: rowsOut.filter((r) => r.isNew).slice(0, 10).map((r) => r.key),
        droppedKeys: rowsOut.filter((r) => r.dropped).slice(0, 10).map((r) => r.key),
        note: `按「${keyCol}」对齐 ${allKeys.size} 个对象，对比 ${metrics.length} 个指标；主指标「${primary}」的涨跌 TOP 已给出。`,
      },
      creditsCharged: 5,
      provenance: { source: 'real', confidence: 1, freshness: new Date().toISOString(), note: '两份真实数据文件的确定性对齐与差值计算，数字均来自文件内容。' },
    };
  }
}

export const DATA_FILE_COMPARE_TOOLS = [DataFileCompareTool];
