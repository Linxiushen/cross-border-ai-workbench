import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * 合并 (Merge) —— 把原始月度快照(每月 TOP200,一行一个 asin-月)去重成
 * 「唯一 ASIN + 月度销售时间序列」主记录。对应文档 step1「原始合并数据」。
 */
@Injectable()
export class CategoryResearchMergeService {
  private readonly logger = new Logger(CategoryResearchMergeService.name);
  constructor(private readonly prisma: PrismaService) {}

  async merge(projectId: string): Promise<{ uniqueAsins: number; snapshots: number }> {
    const snaps = await this.prisma.categoryResearchSnapshot.findMany({
      where: { projectId },
      orderBy: { yearMonth: 'asc' },
    });

    const byAsin = new Map<string, typeof snaps>();
    for (const s of snaps) {
      const arr = byAsin.get(s.asin);
      if (arr) arr.push(s);
      else byAsin.set(s.asin, [s] as any);
    }

    for (const [asin, rows] of byAsin) {
      rows.sort((a, b) => a.yearMonth.localeCompare(b.yearMonth));
      const monthly: Record<string, { units: number | null; revenue: number | null; price: number | null; rank: number | null }> = {};
      for (const r of rows) {
        monthly[r.yearMonth] = {
          units: r.monthlyUnits ?? null,
          revenue: r.monthlyRevenue != null ? Number(r.monthlyRevenue) : null,
          price: r.price != null ? Number(r.price) : null,
          rank: r.rank ?? null,
        };
      }
      const latest = rows[rows.length - 1];
      // 取最早一条非空 detailUrl/image/brand,latest 兜底
      const detailUrl = rows.map((r) => r.detailUrl).find(Boolean) ?? latest.detailUrl ?? null;
      const imageUrl = rows.map((r) => r.imageUrl).find(Boolean) ?? latest.imageUrl ?? null;
      const brand = rows.map((r) => r.brand).find(Boolean) ?? latest.brand ?? null;
      const listingDate = rows.map((r) => r.listingDate).find((d): d is Date => !!d) ?? null;
      const isNew = listingDate ? monthsSince(listingDate) <= 6 : null;

      const base = {
        brand,
        title: latest.title ?? null,
        detailUrl,
        imageUrl,
        firstSeen: rows[0].yearMonth,
        lastSeen: latest.yearMonth,
        monthsCount: rows.length,
        listingDate,
        isNew,
        monthly: monthly as any,
      };

      await this.prisma.categoryResearchRecord.upsert({
        where: { projectId_asin: { projectId, asin } },
        create: { projectId, asin, ...base },
        update: base,
      });
    }

    this.logger.log(`merge project=${projectId}: ${snaps.length} snapshots → ${byAsin.size} unique ASINs`);
    return { uniqueAsins: byAsin.size, snapshots: snaps.length };
  }
}

/** 距今几个月(用于 6 个月内=新品判定) */
function monthsSince(d: Date): number {
  const now = new Date();
  return (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
}
