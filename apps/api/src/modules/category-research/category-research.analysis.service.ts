import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { getTagSchema } from './tag-schemas';
import {
  AnalyzableRecord,
  collectMonths,
  computeCompetitors,
  computeMarketShareTrend,
  computeMonthlyTrend,
  computeQuarterly,
} from './category-research.analytics';

/**
 * 分析 (Analysis) —— 对应文档第 3 点。取数 + 落库;真正的聚合逻辑在 category-research.analytics.ts
 * (纯函数,已单测)。**全确定性,不调 LLM**,保证可复现、不编数。
 */
@Injectable()
export class CategoryResearchAnalysisService {
  private readonly logger = new Logger(CategoryResearchAnalysisService.name);
  constructor(private readonly prisma: PrismaService) {}

  async analyze(projectId: string): Promise<{ reportId: string }> {
    const project = await this.prisma.categoryResearchProject.findUnique({ where: { id: projectId } });
    if (!project) throw new Error('project not found');
    const schema = getTagSchema(project.tagSchema);

    // 内存优化:只取聚合真正需要的字段(不拉 title/detailUrl/imageUrl 等),并设安全上限防 OOM。
    // 现实量级(24月×200=数千唯一 ASIN)单次足够;超大项目(>CAP)记日志截断,届时再上流式聚合。
    const CAP = Math.max(1000, Number(process.env.CR_ANALYZE_CAP || 100000));
    const total = await this.prisma.categoryResearchRecord.count({ where: { projectId } });
    if (total > CAP) {
      this.logger.warn(`analyze project=${projectId}: ${total} records > cap ${CAP},截断分析(如需全量请上流式聚合)`);
    }
    const recordsRaw = await this.prisma.categoryResearchRecord.findMany({
      where: { projectId },
      select: { asin: true, brand: true, isNew: true, tags: true, monthly: true },
      orderBy: { id: 'asc' },
      take: CAP,
    });
    const records: AnalyzableRecord[] = recordsRaw.map((r) => ({
      asin: r.asin,
      brand: r.brand,
      isNew: r.isNew,
      tags: (r.tags as any) ?? null,
      monthly: (r.monthly as any) ?? null,
    }));

    const months = collectMonths(records);
    const data = {
      meta: {
        category: project.category,
        marketplace: project.marketplace,
        uniqueAsins: records.length,
        months,
        generatedAt: new Date().toISOString(),
      },
      monthlyTrend: computeMonthlyTrend(records, months, schema),
      quarterly: computeQuarterly(records, months, schema),
      marketShareTrend: computeMarketShareTrend(records, months, schema),
      competitors: computeCompetitors(records),
      internalDataAnalysis: {
        status: 'reserved',
        note: '人群-价位-SPU 等内部数据分析需接入贵司自家销售数据源(预留)。',
      },
    };

    const report = await this.prisma.categoryResearchReport.create({
      data: { projectId, kind: 'full', data: data as any },
    });
    this.logger.log(`analyze project=${projectId}: ${records.length} records, ${months.length} months → report ${report.id}`);
    return { reportId: report.id };
  }
}
