import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { WebSearchService } from '../web-search/web-search.service';
import {
  UpsertCostProfileDto,
  ProfitPeriod,
  ProfitDimension,
  AnomalySeverity,
  ListSnapshotsQueryDto,
  ListAnomaliesQueryDto,
} from './dto/profit-pulse.dto';

/**
 * ProfitPulseService —— 真利润 + 异常诊断核心。
 *
 * 三大动作:
 *   1. upsertCostProfile  —— 卖家维护每个 SKU 的 COGS / 头程 / 包装 / 其它
 *   2. runRollup          —— 把 AmazonOrderItem (revenue/fees/refunds) + AmazonAdCampaign.spendCents7d
 *                            按 SKU × period 聚合成 SkuProfitSnapshot, 算 marginPct / acosPct
 *   3. detectAnomalies    —— 对每个 SKU 在最新 snapshot 上跑 z-score, 命中阈值则建 ProfitAnomaly
 *
 * **所有查询强制 tenantId 过滤**, 写入也带 tenantId, 杜绝跨租户泄漏.
 *
 * 注: 真实 Amazon fees breakdown 需要 GET_FBA_ESTIMATED_FBA_FEES + GET_AFN_INVENTORY_DATA_BY_COUNTRY,
 * MVP 用 (priceCents * 0.15 + shippingCents) 当 Amazon fees 占位 —— 与 PnL 一致, 后续接真实报表替换.
 */
@Injectable()
export class ProfitPulseService {
  private readonly logger = new Logger(ProfitPulseService.name);

  // 异常 z-score 阈值
  private readonly Z_MED = 1.5;
  private readonly Z_HIGH = 2.5;
  // 滚动窗口（用于算均值/标准差）
  private readonly ROLL_WINDOW = 14;

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
    private readonly moduleRef: ModuleRef,
  ) {}

  // ════════════════════════════════════════════════════════════════
  // 1. COGS 维护
  // ════════════════════════════════════════════════════════════════
  async upsertCostProfile(tenantId: string, dto: UpsertCostProfileDto) {
    if (!dto.sku?.trim()) throw new BadRequestException('sku 必填');
    const effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : new Date();

    // 同一 SKU 同 effectiveFrom 视为同一条 (用 unique 索引保证); 不存在就 create.
    return this.prisma.skuCostProfile.upsert({
      where: {
        tenantId_sku_effectiveFrom: {
          tenantId,
          sku: dto.sku,
          effectiveFrom,
        },
      },
      update: {
        unitCogsCents: dto.unitCogsCents,
        inboundCostCents: dto.inboundCostCents ?? 0,
        packagingCostCents: dto.packagingCostCents ?? 0,
        otherCostCents: dto.otherCostCents ?? 0,
      },
      create: {
        tenantId,
        sku: dto.sku,
        unitCogsCents: dto.unitCogsCents,
        inboundCostCents: dto.inboundCostCents ?? 0,
        packagingCostCents: dto.packagingCostCents ?? 0,
        otherCostCents: dto.otherCostCents ?? 0,
        effectiveFrom,
      },
    });
  }

  /** 返回某 SKU 在 atDate 时点生效的最新 COGS profile */
  private async resolveCostProfile(
    tenantId: string,
    sku: string,
    atDate: Date,
  ): Promise<{ unit: number; inbound: number; packaging: number; other: number }> {
    const p = await this.prisma.skuCostProfile.findFirst({
      where: { tenantId, sku, effectiveFrom: { lte: atDate } },
      orderBy: { effectiveFrom: 'desc' },
    });
    return {
      unit: p?.unitCogsCents ?? 0,
      inbound: p?.inboundCostCents ?? 0,
      packaging: p?.packagingCostCents ?? 0,
      other: p?.otherCostCents ?? 0,
    };
  }

  // ════════════════════════════════════════════════════════════════
  // 2. Rollup —— 拉订单 + 广告 → SkuProfitSnapshot
  // ════════════════════════════════════════════════════════════════
  async runRollup(
    tenantId: string,
    period: ProfitPeriod,
    since?: string,
  ): Promise<{ runId: string; snapshotsWritten: number; anomaliesFound: number }> {
    const runId = cryptoUuid();
    const sinceDate = since ? new Date(since) : new Date(Date.now() - 30 * 24 * 3600_000);
    const accounts = await this.prisma.amazonAccount.findMany({
      where: { tenantId },
      select: { id: true },
    });
    if (accounts.length === 0) {
      this.logger.warn(`tenant ${tenantId} has no Amazon accounts → rollup is a no-op`);
      return { runId, snapshotsWritten: 0, anomaliesFound: 0 };
    }
    const accountIds = accounts.map((a) => a.id);

    // 拉这段时间内全部租户的 order items (join order for purchaseDate + accountId-tenancy)
    const items = await this.prisma.amazonOrderItem.findMany({
      where: {
        order: { accountId: { in: accountIds }, purchaseDate: { gte: sinceDate } },
      },
      include: {
        order: { select: { purchaseDate: true, accountId: true } },
      },
    });

    if (items.length === 0) {
      return { runId, snapshotsWritten: 0, anomaliesFound: 0 };
    }

    // 按 (sku, bucketStart) 聚合
    type Agg = {
      sku: string;
      periodStart: Date;
      periodEnd: Date;
      unitsSold: number;
      revenueCents: number;
      amazonFeesCents: number;
      refundsCents: number;
    };
    const buckets = new Map<string, Agg>();
    for (const it of items) {
      const { start, end } = bucketize(it.order.purchaseDate, period);
      const key = `${it.sku}::${start.toISOString()}`;
      let agg = buckets.get(key);
      if (!agg) {
        agg = {
          sku: it.sku,
          periodStart: start,
          periodEnd: end,
          unitsSold: 0,
          revenueCents: 0,
          amazonFeesCents: 0,
          refundsCents: 0,
        };
        buckets.set(key, agg);
      }
      agg.unitsSold += it.quantity;
      const gross = it.priceCents * it.quantity;
      agg.revenueCents += gross;
      // MVP fee proxy: 15% referral + shipping —— 真实接 SP-API fees report 后替换
      agg.amazonFeesCents += Math.round(gross * 0.15) + (it.shippingCents ?? 0) * it.quantity;
      // promoCents 当作 refund/discount 近似
      agg.refundsCents += (it.promoCents ?? 0) * it.quantity;
    }

    // 广告花费: 按 SKU 聚合不准（campaign 是组级的），MVP 按"该 SKU 所属 ASIN 在 7d 内的 campaign spend 摊分"
    // 简化: 把当前 tenant 所有 campaign 的 spendCents7d 总和按 (该 SKU 销量 / 总销量) 摊
    const campaigns = await this.prisma.amazonAdCampaign.findMany({
      where: { accountId: { in: accountIds } },
      select: { spendCents7d: true },
    });
    const totalAdSpend7d = campaigns.reduce((s, c) => s + c.spendCents7d, 0);
    const totalUnits = Array.from(buckets.values()).reduce((s, a) => s + a.unitsSold, 0) || 1;

    // 写 snapshots
    let snapshotsWritten = 0;
    const writtenIds: { id: string; sku: string }[] = [];
    for (const agg of buckets.values()) {
      const cost = await this.resolveCostProfile(tenantId, agg.sku, agg.periodEnd);
      const cogsCents = (cost.unit + cost.inbound + cost.packaging + cost.other) * agg.unitsSold;
      // ad spend 按周期长度等比缩放 (campaign 是 7d 滚动)
      const periodDays = Math.max(1, (agg.periodEnd.getTime() - agg.periodStart.getTime()) / 86400_000);
      const periodScale = Math.min(1, periodDays / 7);
      const adSpendCents = Math.round(
        ((agg.unitsSold / totalUnits) * totalAdSpend7d) * periodScale,
      );
      const netProfitCents =
        agg.revenueCents - cogsCents - agg.amazonFeesCents - adSpendCents - agg.refundsCents;
      const marginPct =
        agg.revenueCents > 0 ? (netProfitCents / agg.revenueCents) * 100 : 0;
      const acosPct = agg.revenueCents > 0 ? (adSpendCents / agg.revenueCents) * 100 : null;

      // unique per (tenant, sku, period, periodStart) —— upsert
      const snap = await this.prisma.skuProfitSnapshot.upsert({
        where: {
          tenantId_sku_period_periodStart: {
            tenantId,
            sku: agg.sku,
            period,
            periodStart: agg.periodStart,
          },
        },
        create: {
          tenantId,
          sku: agg.sku,
          period,
          periodStart: agg.periodStart,
          periodEnd: agg.periodEnd,
          unitsSold: agg.unitsSold,
          revenueCents: agg.revenueCents,
          cogsCents,
          amazonFeesCents: agg.amazonFeesCents,
          adSpendCents,
          refundsCents: agg.refundsCents,
          netProfitCents,
          marginPct,
          acosPct,
        },
        update: {
          periodEnd: agg.periodEnd,
          unitsSold: agg.unitsSold,
          revenueCents: agg.revenueCents,
          cogsCents,
          amazonFeesCents: agg.amazonFeesCents,
          adSpendCents,
          refundsCents: agg.refundsCents,
          netProfitCents,
          marginPct,
          acosPct,
          computedAt: new Date(),
        },
      });
      writtenIds.push({ id: snap.id, sku: snap.sku });
      snapshotsWritten++;
    }

    // 检测异常 (仅对本次写入的 SKU)
    const anomaliesFound = await this.detectAnomaliesForSnapshots(tenantId, period, writtenIds);
    return { runId, snapshotsWritten, anomaliesFound };
  }

  // ════════════════════════════════════════════════════════════════
  // 3. 异常检测
  // ════════════════════════════════════════════════════════════════
  async detectAnomalies(tenantId: string, period: ProfitPeriod): Promise<any[]> {
    // 拿最新一个 periodStart 的所有 SKU snapshot, 跑 detect
    const latest = await this.prisma.skuProfitSnapshot.findFirst({
      where: { tenantId, period },
      orderBy: { periodStart: 'desc' },
      select: { periodStart: true },
    });
    if (!latest) return [];
    const snaps = await this.prisma.skuProfitSnapshot.findMany({
      where: { tenantId, period, periodStart: latest.periodStart },
      select: { id: true, sku: true },
    });
    const found = await this.detectAnomaliesForSnapshots(tenantId, period, snaps);
    return this.prisma.profitAnomaly.findMany({
      where: { tenantId, snapshot: { period, periodStart: latest.periodStart } },
      orderBy: { detectedAt: 'desc' },
      take: 100,
    });
  }

  private async detectAnomaliesForSnapshots(
    tenantId: string,
    period: ProfitPeriod,
    snapshots: Array<{ id: string; sku: string }>,
  ): Promise<number> {
    let found = 0;
    for (const ref of snapshots) {
      const snap = await this.prisma.skuProfitSnapshot.findUnique({ where: { id: ref.id } });
      if (!snap || snap.tenantId !== tenantId) continue;

      // 拿近 N 期同 SKU 历史 (含本次)
      const history = await this.prisma.skuProfitSnapshot.findMany({
        where: { tenantId, sku: snap.sku, period, periodStart: { lte: snap.periodStart } },
        orderBy: { periodStart: 'desc' },
        take: this.ROLL_WINDOW,
      });
      if (history.length < 4) continue; // 太短样本不可信

      const dims: ProfitDimension[] = ['margin', 'fees', 'adSpend', 'refunds'];
      for (const dim of dims) {
        const series = history.map((h) => valueOfDimension(h, dim));
        const z = zScore(series[0], series.slice(1));
        const severity = severityOf(z);
        if (!severity) continue;

        // 避免重复 (同 snapshot × 同 dimension 已存在则跳过)
        const exists = await this.prisma.profitAnomaly.findFirst({
          where: { tenantId, snapshotId: snap.id, dimension: dim },
        });
        if (exists) continue;

        await this.prisma.profitAnomaly.create({
          data: {
            tenantId,
            sku: snap.sku,
            snapshotId: snap.id,
            dimension: dim,
            severity,
            zScore: z,
            status: 'open',
          },
        });
        found++;
      }
    }
    return found;
  }

  // ════════════════════════════════════════════════════════════════
  // 4. LLM 叙事 (root-cause)
  // ════════════════════════════════════════════════════════════════
  async explainAnomaly(
    tenantId: string,
    anomalyId: string,
    meta?: { grounded?: boolean },
  ): Promise<string> {
    const anomaly = await this.prisma.profitAnomaly.findUnique({
      where: { id: anomalyId },
      include: { snapshot: true },
    });
    if (!anomaly) throw new NotFoundException('anomaly not found');
    if (anomaly.tenantId !== tenantId) throw new NotFoundException('anomaly not found');

    // 取上一个周期对比
    const prev = await this.prisma.skuProfitSnapshot.findFirst({
      where: {
        tenantId,
        sku: anomaly.sku,
        period: anomaly.snapshot.period,
        periodStart: { lt: anomaly.snapshot.periodStart },
      },
      orderBy: { periodStart: 'desc' },
    });

    const cur = anomaly.snapshot;
    const delta = (a: number, b?: number) => (b ? a - b : a);

    const facts = {
      sku: anomaly.sku,
      dimension: anomaly.dimension,
      severity: anomaly.severity,
      zScore: round2(anomaly.zScore),
      period: cur.period,
      periodStart: cur.periodStart.toISOString().slice(0, 10),
      revenueCents: cur.revenueCents,
      revenueDeltaCents: delta(cur.revenueCents, prev?.revenueCents),
      marginPct: round2(cur.marginPct),
      marginDeltaPct: prev ? round2(cur.marginPct - prev.marginPct) : null,
      adSpendCents: cur.adSpendCents,
      adSpendDeltaCents: delta(cur.adSpendCents, prev?.adSpendCents),
      acosPct: cur.acosPct ? round2(cur.acosPct) : null,
      acosDeltaPct: prev?.acosPct && cur.acosPct ? round2(cur.acosPct - prev.acosPct) : null,
      amazonFeesCents: cur.amazonFeesCents,
      amazonFeesDeltaCents: delta(cur.amazonFeesCents, prev?.amazonFeesCents),
      refundsCents: cur.refundsCents,
      refundsDeltaCents: delta(cur.refundsCents, prev?.refundsCents),
      unitsSold: cur.unitsSold,
      unitsDelta: delta(cur.unitsSold, prev?.unitsSold),
    };

    // ── 真实市场背景 grounding（仅给 LLM 叙事更贴近真实市场，不参与上面的确定性数字）──
    // snapshot 行不带 marketplace/productTitle，所以：marketplace 默认 US；
    // productTitle 从同 SKU 最近一条真实订单行(AmazonOrderItem.title)取，取不到回退 sku。
    const marketplace = (cur as any).marketplace ?? 'US';
    const productTitle = await this.resolveProductTitle(tenantId, anomaly.sku);
    let groundingBlock = '';
    let grounded = false;
    try {
      const ws = this.moduleRef?.get(WebSearchService, { strict: false }) as
        | WebSearchService
        | undefined;
      if (ws && ws.isConfigured()) {
        const query =
          `Amazon ${productTitle || anomaly.sku} ${anomaly.dimension} cost ${facts.period} 2026 ` +
          `fee change competitor price category ACoS trend`;
        const g = await ws.groundingBlock(query, { count: 5, market: marketplace });
        if (g && g.text) {
          groundingBlock = g.text;
          grounded = true;
        }
      }
    } catch (e: any) {
      // grounding 尽力而为，失败就降级为无 grounding（诚实路径不变）。
      this.logger.warn(`profit_pulse grounding failed: ${e?.message ?? e}`);
    }

    const r = await this.structured.complete<{
      narrative: string;
      root_causes: string[];
      next_actions: Array<{ label: string; deep_link?: string }>;
    }>({
      system:
        '你是 Amazon 卖家利润诊断专家。根据 SKU 真利润 snapshot 的环比变化, 写出 root-cause 假设、可落地的下一步动作。语言简洁、数字克制、避免空话。返回中文。',
      user:
        `请基于以下 SKU 利润快照差异, 解释 ${facts.dimension} 维度异常 (z=${facts.zScore})、给出 root cause 假设和 2-3 个具体下一步:\n\n${JSON.stringify(facts, null, 2)}` +
        (grounded
          ? `\n\n## 真实市场背景 (web)\n以下是联网搜到的真实市场资料(费用调整/竞品定价/品类趋势等)，请据此佐证 root cause，但**只引用其中真实出现的信号，不要编造未出现的具体数字/ASIN/搜索量**；快照里的营收/成本数字以上面 JSON 为准:\n${groundingBlock.slice(0, 3500)}`
          : ''),
      schema: {
        type: 'object',
        properties: {
          narrative: { type: 'string', description: '2-3 句叙事 root cause' },
          root_causes: { type: 'array', items: { type: 'string' } },
          next_actions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                deep_link: { type: 'string', description: '前端路径如 /ads 或 /studio' },
              },
              required: ['label'],
            },
          },
        },
        required: ['narrative', 'root_causes', 'next_actions'],
      },
      model: 'sonnet',
      tenantId,
      reasonTag: 'profit_pulse_explain',
    });

    let narrative = '';
    if (r.ok) {
      narrative = `${r.data.narrative}\n\n根因假设:\n${r.data.root_causes.map((c) => `· ${c}`).join('\n')}\n\n下一步:\n${r.data.next_actions
        .map((a) => `· ${a.label}${a.deep_link ? ` → ${a.deep_link}` : ''}`)
        .join('\n')}`;
    } else {
      // LLM 不可用 fallback —— 用事实拼一段
      narrative = fallbackNarrative(facts);
    }

    await this.prisma.profitAnomaly.update({
      where: { id: anomalyId },
      data: { narrative },
    });
    // grounded 只在 LLM 实际成功 + 联网命中时为真（fallback 路径永远是未 grounded 的诚实叙事）。
    if (meta) meta.grounded = grounded && r.ok;
    return narrative;
  }

  /**
   * 取同 SKU 最近一条真实订单行的标题（AmazonOrderItem.title），用于把 grounding 查询锚到真实产品名。
   * 取不到（无订单/无 SP-API 绑定）返回空串，调用方回退到 sku。纯真实 DB 数据、不参与任何数字计算。
   */
  private async resolveProductTitle(tenantId: string, sku: string): Promise<string> {
    try {
      const accounts = await this.prisma.amazonAccount.findMany({
        where: { tenantId },
        select: { id: true },
      });
      if (accounts.length === 0) return '';
      const accountIds = accounts.map((a) => a.id);
      const item = await this.prisma.amazonOrderItem.findFirst({
        where: { sku, order: { accountId: { in: accountIds } } },
        orderBy: { order: { purchaseDate: 'desc' } },
        select: { title: true },
      });
      return item?.title?.trim() ?? '';
    } catch {
      return '';
    }
  }

  // ════════════════════════════════════════════════════════════════
  // 5. 查询
  // ════════════════════════════════════════════════════════════════
  async listSnapshots(tenantId: string, q: ListSnapshotsQueryDto) {
    const page = Math.max(1, Number(q.page ?? 1));
    const pageSize = Math.min(200, Math.max(1, Number(q.pageSize ?? 50)));
    const sort = q.sort ?? 'netProfitCents';
    const dir = q.dir ?? 'desc';

    // 只取最新一个 periodStart 的 SKU 行
    const latest = await this.prisma.skuProfitSnapshot.findFirst({
      where: { tenantId, period: q.period },
      orderBy: { periodStart: 'desc' },
      select: { periodStart: true },
    });
    if (!latest) return { rows: [], total: 0, periodStart: null };

    const where = { tenantId, period: q.period, periodStart: latest.periodStart };
    const [rows, total] = await Promise.all([
      this.prisma.skuProfitSnapshot.findMany({
        where,
        orderBy: { [sort]: dir } as any,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.skuProfitSnapshot.count({ where }),
    ]);
    return { rows, total, periodStart: latest.periodStart, page, pageSize };
  }

  async listAnomalies(tenantId: string, q: ListAnomaliesQueryDto) {
    const where: any = { tenantId };
    if (q.severity) where.severity = q.severity;
    if (q.since) where.detectedAt = { gte: new Date(q.since) };
    return this.prisma.profitAnomaly.findMany({
      where,
      orderBy: [{ severity: 'desc' }, { detectedAt: 'desc' }],
      take: 200,
      include: { snapshot: true },
    });
  }

  async getSkuDetail(tenantId: string, sku: string, period: ProfitPeriod) {
    const snapshots = await this.prisma.skuProfitSnapshot.findMany({
      where: { tenantId, sku, period },
      orderBy: { periodStart: 'desc' },
      take: 30,
    });
    const latestAnomaly = await this.prisma.profitAnomaly.findFirst({
      where: { tenantId, sku },
      orderBy: { detectedAt: 'desc' },
    });
    return {
      sku,
      period,
      snapshots,
      latestAnomaly,
      narrative: latestAnomaly?.narrative ?? null,
    };
  }

  /** MCP tool 入口: 给 SKU + period? 返回结构化诊断 */
  async explainSku(
    tenantId: string,
    sku: string,
    period: ProfitPeriod = 'd',
  ): Promise<{ snapshot: any; anomalies: any[]; narrative: string; grounded: boolean }> {
    const snap = await this.prisma.skuProfitSnapshot.findFirst({
      where: { tenantId, sku, period },
      orderBy: { periodStart: 'desc' },
    });
    if (!snap) {
      return {
        snapshot: null,
        anomalies: [],
        narrative: `SKU ${sku} 尚无 ${period} 维度快照, 请先调 runRollup`,
        grounded: false,
      };
    }
    const anomalies = await this.prisma.profitAnomaly.findMany({
      where: { tenantId, sku, snapshotId: snap.id },
    });
    let narrative = '';
    // grounded 只有当 anomaly 叙事确实用了联网真实市场背景时才为真（穿到 MCP tool 决定 provenance）。
    const meta: { grounded?: boolean } = {};
    if (anomalies.length > 0) {
      narrative = await this.explainAnomaly(tenantId, anomalies[0].id, meta);
    } else {
      narrative = `SKU ${sku} 在 ${snap.periodStart.toISOString().slice(0, 10)} ${period} 周期内未触发异常 (margin ${round2(snap.marginPct)}%, ACoS ${snap.acosPct ? round2(snap.acosPct) + '%' : 'n/a'})`;
    }
    return { snapshot: snap, anomalies, narrative, grounded: meta.grounded === true };
  }
}

// ──────────────── helpers ────────────────

function bucketize(d: Date, period: ProfitPeriod): { start: Date; end: Date } {
  const start = new Date(d);
  start.setUTCHours(0, 0, 0, 0);
  if (period === 'd') {
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end };
  }
  if (period === 'w') {
    const day = start.getUTCDay();
    start.setUTCDate(start.getUTCDate() - day); // 周日开始
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 7);
    return { start, end };
  }
  // monthly
  start.setUTCDate(1);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { start, end };
}

function valueOfDimension(snap: any, dim: ProfitDimension): number {
  switch (dim) {
    case 'margin':
      return snap.marginPct ?? 0;
    case 'fees':
      return snap.amazonFeesCents ?? 0;
    case 'adSpend':
      return snap.adSpendCents ?? 0;
    case 'refunds':
      return snap.refundsCents ?? 0;
  }
}

function zScore(current: number, history: number[]): number {
  if (history.length < 2) return 0;
  const mean = history.reduce((s, v) => s + v, 0) / history.length;
  const variance =
    history.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, history.length - 1);
  const sd = Math.sqrt(variance);
  if (sd < 1e-9) return 0;
  return (current - mean) / sd;
}

function severityOf(z: number): AnomalySeverity | null {
  const abs = Math.abs(z);
  if (abs >= 2.5) return 'high';
  if (abs >= 1.5) return 'med';
  if (abs >= 1.0) return 'low';
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function fallbackNarrative(facts: any): string {
  return `SKU ${facts.sku} 在 ${facts.period} 周期 ${facts.dimension} 维度异常 (z=${facts.zScore}, 严重度 ${facts.severity})。营收 ${(facts.revenueCents / 100).toFixed(2)}, margin ${facts.marginPct}%${facts.marginDeltaPct != null ? ` (环比 ${facts.marginDeltaPct > 0 ? '+' : ''}${facts.marginDeltaPct}pt)` : ''}, 广告 ACoS ${facts.acosPct ?? 'n/a'}%。建议复核近 7 天 PPC 出价与 storage fee 账单。`;
}

function cryptoUuid(): string {
  // Node 18+ 内置 crypto.randomUUID; 避免引入新依赖
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { randomUUID } = require('crypto');
  return randomUUID();
}
