import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult, ProvenanceTag } from '../mcp.types';
import { CategoryResearchService } from '../../modules/category-research/category-research.service';
import { gatherGrounding, ToolGrounding } from './tool-grounding';

/**
 * 品类调研 Agent —— MCP 子工具集（让聊天里的主 Agent 直接驱动「采集→合并→富化→分析」流水线）。
 *
 * 设计与「不编造数字」红线一致：
 *   • 所有工具都是对 CategoryResearchService 的真实调用（写库 / 确定性聚合），provenance='real'。
 *   • 分析全程确定性聚合，不调 LLM，结果可复现。
 *   • 物理属性标签（材质/风格/抽屉数…）需「富化」阶段才有；未富化时分析里这些维度为空 —— 如实留空，绝不臆造。
 *
 * tenantId / userId 一律取自 ctx（JWT/PAT 注入），不信任入参。
 */

function round0(n: any): number {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v) : 0;
}
function round3(n: any): number {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
}
const REAL = (note?: string) => ({ source: 'real' as const, confidence: 1, freshness: new Date().toISOString(), note });

/**
 * 从 grounding 文本里抽取真实来源 URL（groundingBlock 生成的格式里每条结果尾部带 "(url)"）。
 * 仅做确定性解析——URL 都是 provider 真实返回的，不臆造。
 */
function extractSourceUrls(text: string, limit = 5): string[] {
  const urls: string[] = [];
  const re = /\((https?:\/\/[^\s)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && urls.length < limit) {
    if (!urls.includes(m[1])) urls.push(m[1]);
  }
  return urls;
}

/**
 * 把联网 grounding 结果包成一个**定性**的 marketContext 层 —— 与确定性数值并列，绝不回灌进任何数字字段。
 * source==='none'（无 provider / 无命中）时返回 null：调用方保持原有诚实行为，不升级 provenance。
 */
function buildMarketContext(g: ToolGrounding): { text: string; sources: string[]; _note: string } | null {
  if (g.source !== 'web_search' || !g.text) return null;
  return {
    text: g.text,
    sources: extractSourceUrls(g.text),
    _note: '数值为确定性聚合；市场背景来自实时联网检索，仅供定性参考。',
  };
}

/** 数值确定性=真实，仅 marketContext 来自联网 → 单独构造一个 source:'mixed' 的 provenance（不动 REAL 数值口径）。 */
function mixedProvenance(g: ToolGrounding, baseNote: string): ProvenanceTag {
  return {
    source: 'mixed',
    confidence: 1,
    freshness: new Date().toISOString(),
    note: `${baseNote} 摘要数值为确定性聚合（real，可复现）；额外的 marketContext 来自实时联网检索(${g.provider ?? 'web'})，仅供定性参考、未参与任何数值计算。`,
    breakdown: { summary: 'real', marketContext: 'mixed' },
  };
}

/** 把完整报告压成给 LLM 看的紧凑摘要（避免把整份 report.data 塞进上下文）。 */
function summarizeReport(data: any) {
  const meta = data?.meta ?? {};
  const quarterly: any[] = data?.quarterly ?? [];
  const latestQ = quarterly[quarterly.length - 1];
  const competitors: any[] = data?.competitors ?? [];
  return {
    category: meta.category,
    marketplace: meta.marketplace,
    months: Array.isArray(meta.months) ? meta.months.length : 0,
    uniqueAsins: meta.uniqueAsins ?? 0,
    monthlyTrend: (data?.monthlyTrend ?? []).map((m: any) => ({
      month: m.month,
      revenue: round0(m.revenue),
      units: round0(m.units),
      mom: m.mom == null ? null : round3(m.mom),
    })),
    latestQuarter: latestQ
      ? {
          quarter: latestQ.quarter,
          totalRevenue: round0(latestQ.totalRevenue),
          brandConcentration: {
            totalBrands: latestQ.brandConcentration?.totalBrands ?? 0,
            top50Share: round3(latestQ.brandConcentration?.top50Share),
            top5Brands: (latestQ.brandConcentration?.top10 ?? []).slice(0, 5).map((b: any) => ({
              brand: b.brand,
              share: round3(b.share),
              revenue: round0(b.revenue),
            })),
          },
          newVsOld: latestQ.newVsOld
            ? {
                newShare: round3(latestQ.newVsOld?.new?.share),
                oldShare: round3(latestQ.newVsOld?.old?.share),
              }
            : null,
        }
      : null,
    topCompetitors: competitors.slice(0, 5).map((c: any) => ({
      brand: c.brand,
      marketShare: round3(c.marketShare),
      revenue: round0(c.revenue),
      asinCount: c.asinCount,
      topMaterial: c.topMaterial ?? null,
      topStyle: c.topStyle ?? null,
    })),
  };
}

// ─────────────────────────────────────────────────────────────
//  1) category_research_create_project
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchCreateProjectTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_create_project',
    description:
      '创建一个品类调研项目（市场调研流水线的起点）。返回 projectId。' +
      '创建后用 category_research_add_snapshots 灌入月度快照（或等数据源接入后用 ingest），再 merge→analyze 出图。' +
      '若想一步到位，直接用 category_research_run。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    likelyFollowedBy: ['category_research_add_snapshots', 'category_research_run'],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '项目名（自定义，如「斗柜 US 2024-2026」）' },
        category: { type: 'string', description: '品类 key（内置 dresser=斗柜；新增品类需先配 tag schema）' },
        marketplace: { type: 'string', description: '站点，默认 US' },
        monthsBack: { type: 'number', description: '回溯月数，默认 24' },
        topN: { type: 'number', description: '每月 TOP N，默认 200' },
        minMonthlyRevenue: { type: 'number', description: '月销售额下限(USD)，默认 50000' },
      },
      required: ['name', 'category'],
    },
    estimateCredits: () => 3,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const p = await this.svc.createProject(ctx.tenantId, ctx.userId, {
      name: String(input.name),
      category: String(input.category),
      marketplace: input.marketplace,
      monthsBack: input.monthsBack,
      topN: input.topN,
      minMonthlyRevenue: input.minMonthlyRevenue,
    });
    return {
      output: {
        projectId: p.id,
        name: p.name,
        category: p.category,
        marketplace: p.marketplace,
        status: p.status,
        next: '用 category_research_add_snapshots 灌入月度快照，或 category_research_run 一步跑完。',
      },
      creditsCharged: 3,
      provenance: REAL('项目元数据写入数据库。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  2) category_research_list_projects
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchListProjectsTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_list_projects',
    description: '列出当前账号下的品类调研项目（按创建时间倒序）。需要 projectId 时先用它查。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: { type: 'object', properties: {} },
    estimateCredits: () => 1,
  };

  async execute(_input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const projects = await this.svc.listProjects(ctx.tenantId);
    return {
      output: {
        count: projects.length,
        projects: projects.map((p: any) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          marketplace: p.marketplace,
          status: p.status,
          createdAt: p.createdAt,
        })),
      },
      creditsCharged: 1,
      provenance: REAL('数据库项目列表。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  3) category_research_get_project（状态 + 各阶段进度统计）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchGetProjectTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_get_project',
    description:
      '查项目当前状态 + 各阶段进度统计（snapshots 快照数 / records 唯一ASIN / enriched 已富化 / pending 待富化 / needsReview 待校验 / reports 报告数）。' +
      '采集或富化在后台跑时，用它轮询进度。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: '项目 ID' } },
      required: ['projectId'],
    },
    estimateCredits: () => 1,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const p: any = await this.svc.getProject(ctx.tenantId, String(input.projectId));
    return {
      output: {
        id: p.id,
        name: p.name,
        category: p.category,
        marketplace: p.marketplace,
        status: p.status,
        enriching: p.enriching,
        stats: p.stats,
      },
      creditsCharged: 1,
      provenance: REAL('项目状态与统计来自数据库。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  4) category_research_add_snapshots（手动灌入月度快照）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchAddSnapshotsTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_add_snapshots',
    description:
      '向项目灌入月度快照（CategorySnapshotRow[]）。数据源（卖家精灵）未接入时用它手动导入数据跑通流水线。' +
      '每行需 asin + yearMonth("YYYY-MM")；可带 rank/brand/title/price/monthlyUnits/monthlyRevenue/detailUrl/listingDate。' +
      '同「项目+ASIN+月」自动去重。缺 asin/yearMonth 的行被忽略。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    likelyFollowedBy: ['category_research_merge'],
    input_schema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID' },
        rows: {
          type: 'array',
          description: '月度快照数组',
          items: {
            type: 'object',
            properties: {
              asin: { type: 'string' },
              yearMonth: { type: 'string', description: '"YYYY-MM"' },
              rank: { type: 'number' },
              brand: { type: 'string' },
              title: { type: 'string' },
              price: { type: 'number' },
              monthlyUnits: { type: 'number' },
              monthlyRevenue: { type: 'number' },
              detailUrl: { type: 'string' },
              listingDate: { type: 'string', description: 'ISO 日期，用于判定新品' },
            },
            required: ['asin', 'yearMonth'],
          },
        },
      },
      required: ['projectId', 'rows'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const rows = Array.isArray(input.rows) ? input.rows : [];
    const r = await this.svc.addSnapshots(ctx.tenantId, String(input.projectId), rows, 'manual');
    return {
      output: { inserted: r.inserted, submitted: rows.length, next: '下一步：category_research_merge 合并去重成唯一 ASIN。' },
      creditsCharged: 2,
      provenance: REAL('快照写入数据库（去重后）。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  5) category_research_merge
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchMergeTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_merge',
    description: '合并阶段：把月度快照去重成唯一 ASIN 主记录 + 月度时间序列（含首末月、新品判定）。merge 后才能 analyze。',
    avgDurationSec: 2,
    preferredTier: 'haiku',
    complexity: 'low',
    likelyFollowedBy: ['category_research_analyze', 'category_research_enrich'],
    input_schema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: '项目 ID' } },
      required: ['projectId'],
    },
    estimateCredits: () => 3,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const r: any = await this.svc.runMerge(ctx.tenantId, String(input.projectId));
    return {
      output: { uniqueAsins: r.uniqueAsins, snapshots: r.snapshots, next: 'category_research_analyze 出分析报告；或 category_research_enrich 先打物理属性标签。' },
      creditsCharged: 3,
      provenance: REAL('确定性合并去重。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  6) category_research_enrich（启动后台富化打标）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchEnrichTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_enrich',
    description:
      '启动后台富化打标：对每个 ASIN 抓亚马逊详情 + Qwen-VL 识图 + LLM 抽取物理属性标签（材质/风格/抽屉数/尺寸…），按条计费。' +
      '立即返回，后台跑；用 category_research_get_project 轮询 enriched 进度。余额不足会自动暂停（充值后再次调用续跑）。' +
      '注意：富化依赖浏览器自动化，未开启时只有视觉+LLM 部分可用。分析不强依赖富化（未富化也能出趋势/集中度/竞品，只是缺材质/风格维度）。',
    avgDurationSec: 3,
    preferredTier: 'haiku',
    complexity: 'medium',
    requiresApproval: true,
    likelyFollowedBy: ['category_research_get_project', 'category_research_analyze'],
    input_schema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID' },
        concurrency: { type: 'number', description: '并发 worker 数，默认 3，上限 6' },
        batchSize: { type: 'number', description: '每批认领条数，默认 20' },
      },
      required: ['projectId'],
    },
    estimateCredits: () => 5,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const r: any = await this.svc.startEnrich(ctx.tenantId, String(input.projectId), {
      concurrency: input.concurrency,
      batchSize: input.batchSize,
    });
    return {
      output: {
        started: r.started,
        reason: r.reason,
        pending: r.pending,
        note: r.started ? '富化已在后台启动，按条扣费；用 category_research_get_project 看 enriched 进度。' : '未启动（可能已在富化中）。',
      },
      creditsCharged: r.started ? 5 : 0,
      provenance: REAL('启动后台富化任务（每条记录的富化在后台单独按条计费）。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  7) category_research_analyze（确定性聚合出报告）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchAnalyzeTool implements MCPTool {
  constructor(
    private readonly svc: CategoryResearchService,
    private readonly moduleRef: ModuleRef,
  ) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_analyze',
    description:
      '分析阶段：对合并后的记录做全确定性聚合（不调 LLM、可复现），生成报告并返回紧凑摘要：' +
      '月度销售额/销量趋势、季度品牌集中度(TOP50份额)、新品vs老品、TOP 竞品份额。' +
      '材质/风格等物理属性维度需先富化才有，否则相应分项为空（如实留空，不臆造）。' +
      '联网可用时，额外附一个定性的 marketContext（实时市场背景，仅供定性参考，不参与任何数值计算）。',
    avgDurationSec: 3,
    preferredTier: 'haiku',
    complexity: 'medium',
    likelyFollowedBy: ['category_research_report'],
    input_schema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: '项目 ID' } },
      required: ['projectId'],
    },
    estimateCredits: () => 5,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const projectId = String(input.projectId);
    await this.svc.runAnalyze(ctx.tenantId, projectId);
    const report: any = await this.svc.latestReport(ctx.tenantId, projectId);
    const summary = summarizeReport(report.data);
    const enrichedNote =
      summary.uniqueAsins > 0 && (!summary.topCompetitors?.[0]?.topMaterial)
        ? '部分物理属性维度（材质/风格）为空，因为这些 ASIN 尚未富化打标。'
        : undefined;
    const baseNote = ['确定性聚合分析，结果可复现。', enrichedNote].filter(Boolean).join(' ');

    // 附加（不替换）：联网取一层定性市场背景，绝不回灌进任何数值字段。
    const meta = report.data?.meta ?? {};
    const g = await gatherGrounding(this.moduleRef, {
      query: `${meta.category ?? ''} Amazon ${meta.marketplace ?? 'US'} market trend top brands demand 2026`,
      market: meta.marketplace,
      count: 5,
    });
    const marketContext = buildMarketContext(g);

    return {
      output: {
        projectId,
        reportId: report.id,
        summary,
        ...(marketContext ? { marketContext } : {}),
        webUrl: `/category-research/${projectId}`,
      },
      creditsCharged: 5,
      provenance: marketContext ? mixedProvenance(g, baseNote) : REAL(baseNote),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  8) category_research_report（取最新报告摘要）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchReportTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_report',
    description: '取项目最新一份分析报告的紧凑摘要（趋势/集中度/新品占比/竞品）。需要先 analyze 过。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: '项目 ID' } },
      required: ['projectId'],
    },
    estimateCredits: () => 1,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const projectId = String(input.projectId);
    const report: any = await this.svc.latestReport(ctx.tenantId, projectId);
    return {
      output: { projectId, reportId: report.id, generatedAt: report.createdAt, summary: summarizeReport(report.data), webUrl: `/category-research/${projectId}` },
      creditsCharged: 1,
      provenance: REAL('数据库最新报告。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  9) category_research_list_records（富化后的 ASIN 标签记录）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchListRecordsTool implements MCPTool {
  constructor(private readonly svc: CategoryResearchService) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_list_records',
    description: '列出唯一 ASIN 主记录（含标签状态与物理属性标签）。needsReview=true 只看置信度低、待人工校验的。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID' },
        needsReview: { type: 'boolean', description: '只看待校验记录' },
        limit: { type: 'number', description: '返回上限，默认 50，最大 200' },
      },
      required: ['projectId'],
    },
    estimateCredits: () => 1,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const limit = Math.max(1, Math.min(Number(input.limit) || 50, 200));
    const recs: any[] = await this.svc.listRecords(ctx.tenantId, String(input.projectId), {
      needsReview: input.needsReview === true ? true : undefined,
      take: limit,
    });
    return {
      output: {
        count: recs.length,
        records: recs.slice(0, limit).map((r) => ({
          asin: r.asin,
          brand: r.brand,
          title: r.title,
          isNew: r.isNew,
          monthsCount: r.monthsCount,
          tagStatus: r.tagStatus,
          needsReview: r.needsReview,
          tags: r.tags,
        })),
      },
      creditsCharged: 1,
      provenance: REAL('数据库 ASIN 记录。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  10) category_research_run —— 「技能」级一键编排（create→snapshots→merge→analyze）
// ─────────────────────────────────────────────────────────────
@Injectable()
export class CategoryResearchRunTool implements MCPTool {
  constructor(
    private readonly svc: CategoryResearchService,
    private readonly moduleRef: ModuleRef,
  ) {}
  readonly definition: MCPToolDefinition = {
    name: 'category_research_run',
    description:
      '【一键品类调研】把整条流水线串起来跑：可选新建项目 → 灌入你给的月度快照 → 合并 → 分析出报告，直接返回紧凑摘要。' +
      '用法：(a) 已有 projectId：传 projectId（可附 rows 追加快照）即可重跑合并+分析；' +
      '(b) 新建：传 name+category（强烈建议同时传 rows 月度快照，否则无数据可分析——数据源卖家精灵尚未接入，无法自动采集）。' +
      '富化打标默认不触发（耗时且按条计费）；如需物理属性维度，分析后单独调 category_research_enrich。' +
      '成功出报告时，联网可用则额外附一个定性的 marketContext（实时市场背景，仅供定性参考，不参与任何数值计算）。',
    avgDurationSec: 6,
    preferredTier: 'sonnet',
    complexity: 'high',
    likelyFollowedBy: ['category_research_enrich', 'category_research_list_records'],
    input_schema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '已有项目 ID（与 name+category 二选一）' },
        name: { type: 'string', description: '新建项目名（无 projectId 时必填）' },
        category: { type: 'string', description: '品类 key（无 projectId 时必填；内置 dresser）' },
        marketplace: { type: 'string', description: '站点，默认 US' },
        monthsBack: { type: 'number', description: '回溯月数，默认 24' },
        topN: { type: 'number', description: '每月 TOP N，默认 200' },
        minMonthlyRevenue: { type: 'number', description: '月销售额下限(USD)，默认 50000' },
        rows: {
          type: 'array',
          description: '月度快照（CategorySnapshotRow[]）。每行需 asin+yearMonth；可带 brand/price/monthlyUnits/monthlyRevenue/listingDate 等。',
          items: { type: 'object' },
        },
      },
      required: [],
    },
    estimateCredits: () => 10,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const steps: string[] = [];
    let projectId = input.projectId ? String(input.projectId) : '';

    // 1) 解析/新建项目
    if (projectId) {
      await this.svc.getProject(ctx.tenantId, projectId); // 校验归属
    } else {
      if (!input.name || !input.category) {
        return {
          output: { error: '缺少 projectId，且未提供 name+category 用于新建项目。', hint: '请提供已有 projectId，或同时给 name 和 category（建议附 rows 快照）。' },
          creditsCharged: 0,
          provenance: REAL('参数校验失败，未执行。'),
        };
      }
      const p = await this.svc.createProject(ctx.tenantId, ctx.userId, {
        name: String(input.name),
        category: String(input.category),
        marketplace: input.marketplace,
        monthsBack: input.monthsBack,
        topN: input.topN,
        minMonthlyRevenue: input.minMonthlyRevenue,
      });
      projectId = p.id;
      steps.push(`已新建项目 ${p.name}（${projectId}）`);
    }

    // 2) 灌入快照（如给了 rows）
    if (Array.isArray(input.rows) && input.rows.length) {
      const r = await this.svc.addSnapshots(ctx.tenantId, projectId, input.rows, 'manual');
      steps.push(`灌入 ${r.inserted} 条快照`);
    }

    // 3) 没有任何快照 → 无法分析，明确返回（不臆造）
    const detail: any = await this.svc.getProject(ctx.tenantId, projectId);
    if ((detail.stats?.snapshots ?? 0) === 0) {
      return {
        output: {
          projectId,
          status: detail.status,
          steps,
          error: '项目内没有任何月度快照，无法合并/分析。',
          hint: '请通过 rows 传入月度快照（数据源卖家精灵尚未接入，无法自动采集）。',
          webUrl: `/category-research/${projectId}`,
        },
        creditsCharged: 0,
        provenance: REAL('无数据可分析，已如实返回。'),
      };
    }

    // 4) 合并
    const merged: any = await this.svc.runMerge(ctx.tenantId, projectId);
    steps.push(`合并出 ${merged.uniqueAsins} 个唯一 ASIN（${merged.snapshots} 条快照）`);

    // 5) 分析
    await this.svc.runAnalyze(ctx.tenantId, projectId);
    const report: any = await this.svc.latestReport(ctx.tenantId, projectId);
    steps.push('已生成分析报告');
    const summary = summarizeReport(report.data);
    const baseNote = '真实写库 + 确定性聚合分析，结果可复现。富化未触发，物理属性维度可能为空。';

    // 附加（不替换）：成功路径才联网取一层定性市场背景，绝不回灌进任何数值字段。
    const meta = report.data?.meta ?? {};
    const g = await gatherGrounding(this.moduleRef, {
      query: `${input.category ?? meta.category ?? ''} Amazon ${input.marketplace ?? meta.marketplace ?? 'US'} market trend top brands demand 2026`,
      market: input.marketplace ?? meta.marketplace,
      count: 5,
    });
    const marketContext = buildMarketContext(g);

    return {
      output: {
        projectId,
        reportId: report.id,
        steps,
        summary,
        ...(marketContext ? { marketContext } : {}),
        enrichHint: '如需材质/风格/抽屉数等物理属性维度，调 category_research_enrich 启动后台打标（按条计费）。',
        webUrl: `/category-research/${projectId}`,
      },
      creditsCharged: 10,
      provenance: marketContext ? mixedProvenance(g, baseNote) : REAL(baseNote),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  批量导出（供 MCPModule 注册）
// ─────────────────────────────────────────────────────────────
export const CATEGORY_RESEARCH_TOOLS = [
  CategoryResearchCreateProjectTool,
  CategoryResearchListProjectsTool,
  CategoryResearchGetProjectTool,
  CategoryResearchAddSnapshotsTool,
  CategoryResearchMergeTool,
  CategoryResearchEnrichTool,
  CategoryResearchAnalyzeTool,
  CategoryResearchReportTool,
  CategoryResearchListRecordsTool,
  CategoryResearchRunTool,
] as const;
