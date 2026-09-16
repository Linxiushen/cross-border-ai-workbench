import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * SkuOpsSnapshotService —— 运营闭环的"真实数据接口"。把一个 ASIN/SKU 的订单/库存/成本/利润/
 * 评论各路真实数据汇成一个规范化经营快照(SkuOpsSnapshot)，每个字段带来源标注；连不上的如实标
 * needs_input / mock / unavailable，绝不编造。产出 opsLoopInput 可直接喂 ops_loop_review。
 *
 * 设计 + 数据源现状见 deploy/OPS-SNAPSHOT-DATA-INTERFACES.md。
 */
export type FieldSource = 'real' | 'cached_real' | 'estimated' | 'mock' | 'needs_input' | 'unavailable';
export interface FieldVal<T = number> { value: T | null; source: FieldSource; note?: string; }

export interface SkuOpsSnapshot {
  asin: string | null;
  sku: string | null;
  marketplace: string;
  fields: Record<string, FieldVal>;
  opsLoopInput: Record<string, number>;
  dataReadiness: { connected: boolean; realFields: string[]; needsInput: string[]; mock: string[]; unavailable: string[] };
  provenance: { source: 'mixed'; confidence: number; note: string; breakdown: Record<string, string> };
}

const DEF = { leadTimeDays: 75, safetyDays: 35, targetAcosPct: 25 };

@Injectable()
export class SkuOpsSnapshotService {
  private readonly logger = new Logger(SkuOpsSnapshotService.name);
  constructor(private readonly prisma: PrismaService) {}

  async assemble(
    tenantId: string,
    idRaw: string,
    overrides: { leadTimeDays?: number; safetyDays?: number; targetAcosPct?: number } = {},
  ): Promise<SkuOpsSnapshot> {
    const id = String(idRaw ?? '').trim();
    const marketplace = 'US';
    const f: Record<string, FieldVal> = {};

    // tenant 的 amazon 账号(用于按 account 过滤库存) + 是否接了店铺
    const accounts = await this.prisma.amazonAccount.findMany({ where: { tenantId }, select: { id: true, marketplaceId: true } }).catch(() => []);
    const accountIds = accounts.map((a) => a.id);
    const connected = accountIds.length > 0;

    // ── 解析身份：拿到规范的 asin + sku(输入可能是其中之一)──────────
    let asin: string | null = null;
    let sku: string | null = null;
    const looksAsin = /^[A-Z0-9]{10}$/i.test(id);
    const oi = await this.prisma.amazonOrderItem
      .findFirst({ where: { OR: [{ asin: id }, { sku: id }], order: { account: { tenantId } } }, select: { asin: true, sku: true }, orderBy: { id: 'desc' } })
      .catch(() => null);
    if (oi) { asin = oi.asin; sku = oi.sku; }
    else {
      const inv = await this.prisma.amazonInventoryItem
        .findFirst({ where: { OR: [{ asin: id }, { sku: id }], account: { tenantId } }, select: { asin: true, sku: true } })
        .catch(() => null);
      if (inv) { asin = inv.asin ?? (looksAsin ? id : null); sku = inv.sku; }
      else { asin = looksAsin ? id : null; sku = looksAsin ? null : id; }
    }

    const cutoff = new Date(Date.now() - 30 * 86400_000);

    // ── 销量 / 营收(近 30 天真实订单)────────────────────────────────
    if ((asin || sku) && connected) {
      const items = await this.prisma.amazonOrderItem
        .findMany({
          where: { ...(asin ? { asin } : { sku: sku! }), order: { account: { tenantId }, purchaseDate: { gte: cutoff }, orderStatus: { notIn: ['Canceled', 'Cancelled'] } } },
          select: { quantity: true, priceCents: true },
        })
        .catch(() => [] as { quantity: number; priceCents: number }[]);
      const units30 = items.reduce((a, b) => a + (b.quantity || 0), 0);
      const grossCents = items.reduce((a, b) => a + (b.priceCents || 0), 0);
      if (units30 > 0) {
        f.last30Units = { value: units30, source: 'real', note: '近30天已同步订单聚合' };
        f.dailyUnits = { value: round2(units30 / 30), source: 'real' };
        f.sellPrice = { value: round2(grossCents / units30 / 100), source: 'real', note: '订单均价(近30天)' };
      } else {
        f.last30Units = { value: 0, source: 'real', note: '近30天无已同步订单(可能未同步或确实零销)' };
        f.dailyUnits = { value: 0, source: 'real' };
      }
    } else {
      f.dailyUnits = { value: null, source: connected ? 'unavailable' : 'needs_input', note: connected ? '该 ASIN 无订单数据' : '未连接 Amazon 店铺(设置→店铺集成)' };
      f.last30Units = { value: null, source: f.dailyUnits.source };
    }

    // ── 库存(SP-API FBA Inventory 实时)───────────────────────────────
    if ((asin || sku) && connected) {
      const inv = await this.prisma.amazonInventoryItem
        .findFirst({ where: { ...(asin ? { asin } : { sku: sku! }), account: { tenantId } }, orderBy: { lastUpdatedAt: 'desc' }, select: { fulfillableQuantity: true, inboundQuantity: true } })
        .catch(() => null);
      if (inv) {
        f.onHandUnits = { value: inv.fulfillableQuantity, source: 'real', note: 'FBA 可售(近实时)' };
        f.inboundUnits = { value: inv.inboundQuantity, source: 'real' };
      } else {
        f.onHandUnits = { value: null, source: 'unavailable', note: '无该 SKU 库存记录(同步库存后可得)' };
        f.inboundUnits = { value: null, source: 'unavailable' };
      }
    } else {
      f.onHandUnits = { value: null, source: connected ? 'unavailable' : 'needs_input', note: connected ? '无库存记录' : '未连接 Amazon 店铺' };
      f.inboundUnits = { value: null, source: f.onHandUnits.source };
    }

    // ── 单件到岸成本(卖家录入的 SkuCostProfile)─────────────────────────
    if (sku) {
      const cp = await this.prisma.skuCostProfile
        .findFirst({ where: { tenantId, sku, effectiveFrom: { lte: new Date() } }, orderBy: { effectiveFrom: 'desc' } })
        .catch(() => null);
      if (cp) {
        const totalCents = (cp.unitCogsCents || 0) + (cp.inboundCostCents || 0) + (cp.packagingCostCents || 0) + (cp.otherCostCents || 0);
        f.unitCost = { value: round2(totalCents / 100), source: 'real', note: '卖家录入成本档(COGS+头程+包装+其它)' };
      } else f.unitCost = { value: null, source: 'needs_input', note: 'SP-API 拿不到成本，请在利润脉搏录入成本档(upsertCostProfile)' };
    } else f.unitCost = { value: null, source: 'needs_input', note: '无 SKU，无法取成本' };

    // ── 利润快照(profit-pulse 计算的月度)→ 主要拿 ACOS/售价兜底 ──────────
    let acosFromSnap: number | null = null;
    if (sku) {
      const snap = await this.prisma.skuProfitSnapshot
        .findFirst({ where: { tenantId, sku, period: 'm' }, orderBy: { periodStart: 'desc' }, select: { acosPct: true, revenueCents: true, unitsSold: true } })
        .catch(() => null);
      if (snap?.acosPct != null) acosFromSnap = snap.acosPct;
      if (!f.sellPrice && snap && snap.unitsSold > 0) f.sellPrice = { value: round2(snap.revenueCents / snap.unitsSold / 100), source: 'cached_real', note: '上月利润快照均价' };
    }

    // ── 广告 ACOS(⚠ 当前 Ads API 未接 = mock，不可信)────────────────────
    if (acosFromSnap != null) {
      f.acosPct = { value: round2(acosFromSnap), source: 'mock', note: '⚠ Amazon Ads API 未接入，ACOS 基于合成广告花费，仅占位、不可用于决策。接通 Ads API 或手动录入真实广告花费后才可信。' };
    } else f.acosPct = { value: null, source: 'needs_input', note: 'Ads API 未接，请手动提供当前 ACOS' };

    // ── 评分 / 评论数(Review 聚合 → AsinSnapshot 兜底)──────────────────
    if (asin) {
      const ragg = await this.prisma.review.aggregate({ where: { tenantId, asin }, _avg: { rating: true }, _count: { _all: true } }).catch(() => null as any);
      if (ragg && ragg._count?._all > 0) {
        f.rating = { value: round2(ragg._avg.rating ?? 0), source: 'real', note: `${ragg._count._all} 条已采集评论均分` };
        f.reviewCount = { value: ragg._count._all, source: 'cached_real', note: '已采集评论数(非 listing 实时总数)' };
      }
      if (!f.rating || !f.reviewCount) {
        const as = await this.prisma.asinSnapshot.findFirst({ where: { tenantId, asin }, orderBy: { takenAt: 'desc' }, select: { rating: true, reviewCount: true, priceCents: true } }).catch(() => null);
        if (as) {
          if (!f.rating && as.rating != null) f.rating = { value: round2(as.rating), source: 'cached_real', note: '选品扫描快照评分' };
          if (!f.reviewCount && as.reviewCount != null) f.reviewCount = { value: as.reviewCount, source: 'cached_real' };
          if (!f.sellPrice && as.priceCents != null) f.sellPrice = { value: round2(as.priceCents / 100), source: 'cached_real', note: '选品扫描快照价' };
        }
      }
    }
    f.rating = f.rating ?? { value: null, source: 'needs_input', note: '无评论数据，请提供评分' };
    f.reviewCount = f.reviewCount ?? { value: null, source: 'needs_input' };
    f.sellPrice = f.sellPrice ?? { value: null, source: 'needs_input', note: '无售价数据，请提供' };

    // ── 卖家运营参数(SP-API 给不了，未建表 → overrides 或默认，标 needs_input)──
    f.leadTimeDays = numField(overrides.leadTimeDays, DEF.leadTimeDays, '备货周期(海外默认 75 天)，建议录入真实值');
    f.safetyDays = numField(overrides.safetyDays, DEF.safetyDays, '安全库存天数(默认 35)');
    f.targetAcosPct = numField(overrides.targetAcosPct, DEF.targetAcosPct, '目标 ACOS(默认 25%)');

    // ── 汇总：opsLoopInput(只含有值的)+ readiness ───────────────────────
    const opsLoopInput: Record<string, number> = {};
    for (const [k, v] of Object.entries(f)) if (typeof v.value === 'number') opsLoopInput[k] = v.value;
    const bySrc = (s: FieldSource) => Object.entries(f).filter(([, v]) => v.source === s).map(([k]) => k);
    const realFields = [...bySrc('real'), ...bySrc('cached_real')];

    return {
      asin, sku, marketplace,
      fields: f,
      opsLoopInput,
      dataReadiness: { connected, realFields, needsInput: bySrc('needs_input'), mock: bySrc('mock'), unavailable: bySrc('unavailable') },
      provenance: {
        source: 'mixed',
        confidence: connected ? 0.8 : 0.3,
        note:
          (connected ? '已连接 Amazon 店铺。' : '未连接 Amazon 店铺，多数字段需手动提供或先去设置→店铺集成绑定。') +
          ' 销量/库存/成本/评论为真实或卖家录入；ACOS 当前为合成占位(Ads API 未接)；备货周期/安全库存/目标ACOS 为默认值需录入。所有缺失字段如实标注，未编造。',
        breakdown: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.source])),
      },
    };
  }
}

function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function numField(override: number | undefined, def: number, note: string): FieldVal {
  return typeof override === 'number' && Number.isFinite(override)
    ? { value: override, source: 'real', note: '调用方提供' }
    : { value: def, source: 'needs_input', note };
}
