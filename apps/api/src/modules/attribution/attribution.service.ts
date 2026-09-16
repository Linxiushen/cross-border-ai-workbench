import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

export interface AttribContext {
  visitorId: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  referer?: string;
  landingPath?: string;
}

@Injectable()
export class AttributionService {
  constructor(private readonly prisma: PrismaService) {}

  /** 前端在用户首次到达落地页时调用，把 UTM 参数 + visitor cookie 入库 */
  track(ctx: AttribContext, event: string, opts: { userId?: string; amountCents?: number } = {}) {
    return this.prisma.attributionEvent.create({
      data: {
        visitorId: ctx.visitorId,
        userId: opts.userId ?? null,
        utmSource: ctx.utmSource,
        utmMedium: ctx.utmMedium,
        utmCampaign: ctx.utmCampaign,
        utmContent: ctx.utmContent,
        referer: ctx.referer,
        landingPath: ctx.landingPath,
        event,
        amountCents: opts.amountCents,
      },
    });
  }

  /** 看每个 source 的漏斗转化 */
  async funnelBySource(days = 30) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<Array<{ source: string; event: string; n: bigint }>>`
      SELECT COALESCE(utm_source, 'direct') AS source, event, COUNT(*) AS n
      FROM attribution_events
      WHERE created_at >= ${since}
      GROUP BY source, event
      ORDER BY source, event
    `;
    const map: Record<string, Record<string, number>> = {};
    for (const r of rows) {
      const k = r.source ?? 'direct';
      map[k] = map[k] ?? {};
      map[k][r.event] = Number(r.n);
    }
    return Object.entries(map).map(([source, counts]) => ({
      source,
      landing: counts.landing ?? 0,
      signup: counts.signup ?? 0,
      first_chat: counts.first_chat ?? 0,
      first_purchase: counts.first_purchase ?? 0,
      signupRate: counts.landing ? +((counts.signup ?? 0) / counts.landing).toFixed(3) : 0,
      purchaseRate: counts.signup ? +((counts.first_purchase ?? 0) / counts.signup).toFixed(3) : 0,
    }));
  }
}
