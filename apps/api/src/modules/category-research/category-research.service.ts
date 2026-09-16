import { ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { CategoryResearchMergeService } from './category-research.merge.service';
import { CategoryResearchEnrichmentService } from './category-research.enrichment.service';
import { CategoryResearchAnalysisService } from './category-research.analysis.service';
import { CATEGORY_DATA_SOURCE, CategoryDataSource, CategorySnapshotRow } from './sources/category-data-source';
import { getTagSchema } from './tag-schemas';

interface CreateProjectInput {
  name: string;
  category: string;
  marketplace?: string;
  tagSchema?: string;
  monthsBack?: number;
  topN?: number;
  minMonthlyRevenue?: number;
}

/**
 * 品类调研编排器 —— 串起 采集→合并→富化→分析 四阶段,并提供项目 CRUD/状态。
 * 采集走预留的数据源(卖家精灵 API/MCP);未接入时可用 addSnapshots 手动灌数据跑通后续。
 */
@Injectable()
export class CategoryResearchService {
  private readonly logger = new Logger(CategoryResearchService.name);
  /** 正在后台富化的 projectId(单实例内存守卫,防重复启动) */
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly mergeSvc: CategoryResearchMergeService,
    private readonly enrichSvc: CategoryResearchEnrichmentService,
    private readonly analysisSvc: CategoryResearchAnalysisService,
    @Optional() @Inject(CATEGORY_DATA_SOURCE) private readonly source?: CategoryDataSource,
  ) {}

  async createProject(tenantId: string, userId: string | undefined, dto: CreateProjectInput) {
    const schema = getTagSchema(dto.tagSchema ?? dto.category);
    return this.prisma.categoryResearchProject.create({
      data: {
        tenantId,
        userId: userId ?? null,
        name: dto.name,
        category: dto.category,
        marketplace: dto.marketplace ?? 'US',
        tagSchema: dto.tagSchema ?? (getTagSchema(dto.category).key),
        status: 'draft',
        config: {
          monthsBack: dto.monthsBack ?? 24,
          topN: dto.topN ?? 200,
          minMonthlyRevenue: dto.minMonthlyRevenue ?? 50000,
          priceBands: schema.priceBands.map((b) => b.label),
        } as any,
      },
    });
  }

  async listProjects(tenantId: string) {
    return this.prisma.categoryResearchProject.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  private async requireProject(tenantId: string, id: string) {
    const p = await this.prisma.categoryResearchProject.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('project not found');
    if (p.tenantId !== tenantId) throw new ForbiddenException('not your project');
    return p;
  }

  async getProject(tenantId: string, id: string) {
    const p = await this.requireProject(tenantId, id);
    const [snapshots, records, enriched, pending, needsReview, reports] = await Promise.all([
      this.prisma.categoryResearchSnapshot.count({ where: { projectId: id } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId: id } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId: id, tagStatus: 'enriched' } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId: id, tagStatus: { in: ['pending', 'processing'] } } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId: id, needsReview: true } }),
      this.prisma.categoryResearchReport.count({ where: { projectId: id } }),
    ]);
    return { ...p, enriching: this.isEnriching(id), stats: { snapshots, records, enriched, pending, needsReview, reports } };
  }

  /**
   * 启动**后台**采集:按月调用数据源拉 TOP-N 落快照,逐月更新进度。立即返回。
   * (数据源拉 24 个月会很慢,绝不能卡在 HTTP 请求里。)未接入数据源时后台会把项目置 failed。
   */
  async startIngest(tenantId: string, projectId: string) {
    await this.requireProject(tenantId, projectId);
    if (this.running.has(projectId)) return { started: false, reason: '该项目有任务正在运行' };
    if (!this.source) throw new Error('未配置数据源');
    this.running.add(projectId);
    await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'ingesting' } });
    void this.runIngestLoop(projectId).finally(() => this.running.delete(projectId));
    return { started: true };
  }

  private async runIngestLoop(projectId: string) {
    try {
      const p = await this.prisma.categoryResearchProject.findUnique({ where: { id: projectId } });
      if (!p || !this.source) throw new Error('project/source missing');
      const cfg: any = p.config ?? {};
      const months = lastNMonths(cfg.monthsBack ?? 24);
      let inserted = 0;
      for (let i = 0; i < months.length; i++) {
        const rows = await this.source.fetchTopAsins({
          category: p.category,
          marketplace: p.marketplace,
          yearMonth: months[i],
          topN: cfg.topN ?? 200,
          minMonthlyRevenue: cfg.minMonthlyRevenue ?? 50000,
        });
        inserted += await this.insertSnapshots(projectId, rows, this.source.name);
        await this.prisma.categoryResearchProject
          .update({ where: { id: projectId }, data: { stats: { ingestMonthsDone: i + 1, ingestMonthsTotal: months.length, snapshots: inserted } as any } })
          .catch(() => {});
      }
      await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'ingested' } }).catch(() => {});
      this.logger.log(`ingest done project=${projectId}: ${inserted} snapshots / ${months.length} months`);
    } catch (e: any) {
      this.logger.error(`ingest loop project=${projectId} failed: ${e?.message ?? e}`);
      await this.prisma.categoryResearchProject
        .update({ where: { id: projectId }, data: { status: 'failed', stats: { error: String(e?.message ?? e).slice(0, 300) } as any } })
        .catch(() => {});
    }
  }

  /** 手动灌入快照(没接数据源时跑通 merge/enrich/analyze 用;也可做导入) */
  async addSnapshots(tenantId: string, projectId: string, rows: CategorySnapshotRow[], source = 'manual') {
    await this.requireProject(tenantId, projectId);
    const inserted = await this.insertSnapshots(projectId, rows, source);
    return { inserted };
  }

  private async insertSnapshots(projectId: string, rows: CategorySnapshotRow[], source: string): Promise<number> {
    if (!rows?.length) return 0;
    // upsert 去重(同 project+asin+月唯一);分批 createMany + skipDuplicates
    const data = rows
      .filter((r) => r.asin && r.yearMonth)
      .map((r) => ({
        projectId,
        asin: r.asin,
        yearMonth: r.yearMonth,
        rank: r.rank ?? null,
        brand: r.brand ?? null,
        title: r.title ?? null,
        detailUrl: r.detailUrl ?? null,
        imageUrl: r.imageUrl ?? null,
        price: r.price != null ? (r.price as any) : null,
        monthlyUnits: r.monthlyUnits ?? null,
        monthlyRevenue: r.monthlyRevenue != null ? (r.monthlyRevenue as any) : null,
        listingDate: r.listingDate ? new Date(r.listingDate) : null,
        raw: (r.raw ?? (r.attributes ? { attributes: r.attributes } : null)) as any,
        source,
      }));
    let n = 0;
    for (let i = 0; i < data.length; i += 500) {
      const res = await this.prisma.categoryResearchSnapshot.createMany({ data: data.slice(i, i + 500), skipDuplicates: true });
      n += res.count;
    }
    return n;
  }

  async runMerge(tenantId: string, projectId: string) {
    await this.requireProject(tenantId, projectId);
    const r = await this.mergeSvc.merge(projectId);
    await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'merged' } });
    return r;
  }

  /**
   * 启动**后台**富化:立即返回,不阻塞 HTTP 请求(避免大批量时请求超时)。
   * 客户端轮询 GET /projects/:id 看 stats 进度。幂等:已在跑则不重复启动。
   */
  async startEnrich(tenantId: string, projectId: string, opts: { concurrency?: number; batchSize?: number } = {}) {
    await this.requireProject(tenantId, projectId);
    if (this.running.has(projectId)) return { started: false, reason: '该项目正在富化中' };
    this.running.add(projectId);
    // 崩溃恢复:上次中断遗留的 processing 重置回 pending,可重新认领
    await this.prisma.categoryResearchRecord.updateMany({ where: { projectId, tagStatus: 'processing' }, data: { tagStatus: 'pending' } });
    await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'enriching' } });
    const pending = await this.prisma.categoryResearchRecord.count({ where: { projectId, tagStatus: 'pending' } });
    void this.runEnrichLoop(tenantId, projectId, opts).finally(() => this.running.delete(projectId));
    return { started: true, pending };
  }

  private async runEnrichLoop(tenantId: string, projectId: string, opts: { concurrency?: number; batchSize?: number }) {
    const batch = Math.max(1, Math.min(opts.batchSize ?? 20, 50));
    const conc = Math.max(1, Math.min(opts.concurrency ?? 3, 6));
    try {
      for (;;) {
        const r = await this.enrichSvc.enrich(projectId, tenantId, batch, conc);
        await this.refreshStats(projectId);
        if (r.paused) {
          await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'paused' } }).catch(() => {});
          this.logger.warn(`enrich 暂停(余额不足) project=${projectId} —— 充值后再次 POST enrich 续跑`);
          return;
        }
        if (r.remaining === 0 || r.processed === 0) break;
      }
      await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'analyzed' } }).catch(() => {});
      this.logger.log(`enrich loop done project=${projectId}`);
    } catch (e: any) {
      this.logger.error(`enrich loop project=${projectId} failed: ${e?.message ?? e}`);
      await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'failed' } }).catch(() => {});
    }
  }

  private async refreshStats(projectId: string) {
    const [records, enriched, needsReview, pending] = await Promise.all([
      this.prisma.categoryResearchRecord.count({ where: { projectId } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId, tagStatus: 'enriched' } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId, needsReview: true } }),
      this.prisma.categoryResearchRecord.count({ where: { projectId, tagStatus: 'pending' } }),
    ]);
    await this.prisma.categoryResearchProject
      .update({ where: { id: projectId }, data: { stats: { records, enriched, needsReview, pending } as any } })
      .catch(() => {});
  }

  isEnriching(projectId: string): boolean {
    return this.running.has(projectId);
  }

  async runAnalyze(tenantId: string, projectId: string) {
    await this.requireProject(tenantId, projectId);
    const r = await this.analysisSvc.analyze(projectId);
    await this.prisma.categoryResearchProject.update({ where: { id: projectId }, data: { status: 'done' } });
    return r;
  }

  async latestReport(tenantId: string, projectId: string) {
    await this.requireProject(tenantId, projectId);
    const report = await this.prisma.categoryResearchReport.findFirst({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });
    if (!report) throw new NotFoundException('no report yet — run analyze first');
    return report;
  }

  async listRecords(tenantId: string, projectId: string, opts: { needsReview?: boolean; take?: number } = {}) {
    await this.requireProject(tenantId, projectId);
    return this.prisma.categoryResearchRecord.findMany({
      where: { projectId, ...(opts.needsReview != null ? { needsReview: opts.needsReview } : {}) },
      orderBy: { createdAt: 'asc' },
      take: Math.min(opts.take ?? 200, 1000),
    });
  }

  /**
   * 导出**标签宽表** CSV(文档的核心产出物之一)。含基础字段 + 全部标签维度 +
   * 汇总销售额/均价。富化中途也能导(导已完成的部分)。带 UTF-8 BOM,Excel 直接打开不乱码。
   */
  async exportCsv(tenantId: string, projectId: string): Promise<string> {
    const p = await this.requireProject(tenantId, projectId);
    const schema = getTagSchema(p.tagSchema);
    const CAP = Math.max(1000, Number(process.env.CR_ANALYZE_CAP || 100000));
    const recs = await this.prisma.categoryResearchRecord.findMany({
      where: { projectId },
      select: {
        asin: true, brand: true, title: true, detailUrl: true, firstSeen: true, lastSeen: true,
        monthsCount: true, isNew: true, tagStatus: true, tagConfidence: true, tags: true, monthly: true,
      },
      orderBy: { id: 'asc' },
      take: CAP,
    });
    const dims = schema.dimensions.map((d) => d.key);
    const header = ['asin', 'brand', 'title', 'first_seen', 'last_seen', 'months', 'is_new', 'tag_status', 'tag_confidence', ...dims, 'total_revenue', 'avg_price', 'detail_url'];
    const lines = [header.map(csvCell).join(',')];
    for (const r of recs) {
      const tags: any = (r.tags as any) ?? {};
      const monthly: any = (r.monthly as any) ?? {};
      const cells: any[] = Object.values(monthly);
      const totalRev = cells.reduce((s, c) => s + (Number(c?.revenue) || 0), 0);
      const prices = cells.map((c) => c?.price).filter((x) => x != null).map(Number);
      const avgPrice = prices.length ? prices.reduce((s, x) => s + x, 0) / prices.length : '';
      const tagVals = dims.map((k) => {
        const v = tags[k];
        return Array.isArray(v) ? v.join('|') : v ?? '';
      });
      const row = [
        r.asin, r.brand ?? '', r.title ?? '', r.firstSeen ?? '', r.lastSeen ?? '', r.monthsCount,
        r.isNew == null ? '' : r.isNew ? '新品' : '老品', r.tagStatus, r.tagConfidence ?? '',
        ...tagVals, Math.round(totalRev * 100) / 100, avgPrice === '' ? '' : Math.round(Number(avgPrice) * 100) / 100, r.detailUrl ?? '',
      ];
      lines.push(row.map(csvCell).join(','));
    }
    return '﻿' + lines.join('\r\n'); // BOM + CRLF,Excel 友好
  }
}

/** CSV 单元格转义:含逗号/引号/换行时加双引号并把内部 " 变 "" */
function csvCell(v: any): string {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 最近 N 个月的 "YYYY-MM"(升序,含当月) */
function lastNMonths(n: number): string[] {
  const out: string[] = [];
  const d = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const dt = new Date(d.getFullYear(), d.getMonth() - i, 1);
    out.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}
