import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { SkuOpsSnapshotService } from '../../modules/ops-snapshot/sku-ops-snapshot.service';

/**
 * 运营闭环体检 (ops_loop_review) —— 跨境电商"经营大脑"工具。
 *
 * 背景（2025-2026 行业研究）：跨境电商已从"铺货/低价/多 SKU 先上架再测"转向"品牌化 +
 * 服务闭环 + 品质优先"。真正拉开差距的不是单点工具，而是把
 *   利润 → 库存补货(现金流) → 广告效率 → 评论/VOC → 复盘迭代
 * 串成一条会自我驱动的**经营闭环**（ERP/经营大脑）。本项目前半段（选品/关键词/Listing/
 * 作图/广告建议/各种计算器）很强，缺的就是把它们连起来、按 SKU 端到端体检、给出"下一步该做
 * 什么"的闭环。本工具补这一环。
 *
 * 纯计算 + 规则，确定性、不编造。费率阈值用 2026 美国站基线（见常量），属估算起点。
 */

// ── 2026 美国站 FBA 关键阈值（公开规则，作为基线估算）──────────────────
const LOW_INV_DAYS = 28; // 历史可售天数 < 28 → 低库存水平费(按 FNSKU)
const AGED_INV_DAYS = 181; // 库龄 > 181 天 → 陈货附加费(2026 从 271 降到 181)
const PEAK_STORAGE = 2.4; // Oct–Dec 标准件仓储费 $/立方英尺
const OFFPEAK_STORAGE = 0.87; // Jan–Sep
const DEFAULT_LEAD_DAYS = 75; // 海外卖家真实备货周期(产+运+清关+入仓)通常 60–90 天
const DEFAULT_SAFETY_DAYS = 35; // 安全库存 30–45 天(避开 28 天低库存费、又不到 181 天陈货)
const DEFAULT_REFERRAL_PCT = 15;
const DEFAULT_TARGET_ACOS = 25;
const STAR_LIFT = 0.26; // 每提升 1 星 ≈ 销量 +26%(行业研究)

function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function num(v: any): number | undefined { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : undefined; }
function pct(n: number): string { return `${round2(n)}%`; }

type Health = 'good' | 'watch' | 'risk' | 'unknown';
interface Stage { stage: string; status: Health; metric: string; action: string | null; }

@Injectable()
export class OpsLoopReviewTool implements MCPTool {
  definition: MCPToolDefinition = {
    name: 'ops_loop_review',
    description:
      '运营闭环体检("经营大脑")。给定一个产品/SKU 的端到端经营数据，对【利润 → 库存补货(含 2026 FBA 低库存/陈货/仓储费) → 广告效率(投放-销售-反馈) → 评论/VOC → 现金流】整条闭环逐环节体检，' +
      '算出每环节健康度(good/watch/risk)+ 关键指标，并给出按优先级排序的"下一步动作"和驱动下一轮经营的闭环建议。纯计算/规则，不编造。卖家想"全面看一个产品该怎么运营/下一步做什么"时用它。',
    input_schema: {
      type: 'object',
      properties: {
        product: { type: 'string', description: '产品名或 ASIN' },
        marketplace: { type: 'string', description: '站点，默认 US' },
        // 经济
        sellPrice: { type: 'number', description: '售价 (USD)' },
        unitCost: { type: 'number', description: '单件到岸成本(采购+头程+关税) (USD)' },
        fbaFeePerUnit: { type: 'number', description: '单件 FBA 配送费 (USD，可选)' },
        referralPct: { type: 'number', description: '平台佣金 %(可选，默认 15)' },
        // 销量/库存
        dailyUnits: { type: 'number', description: '日均销量(件/天)' },
        last30Units: { type: 'number', description: '近 30 天销量(件，与 dailyUnits 二选一)' },
        onHandUnits: { type: 'number', description: 'FBA 在仓可售库存(件)' },
        inboundUnits: { type: 'number', description: '在途/入库中库存(件，可选)' },
        leadTimeDays: { type: 'number', description: '备货周期天数(可选，海外默认 75)' },
        safetyDays: { type: 'number', description: '安全库存天数(可选，默认 35)' },
        // 广告
        acosPct: { type: 'number', description: '当前 ACOS %(可选)' },
        targetAcosPct: { type: 'number', description: '目标 ACOS %(可选，默认 25)' },
        tacosPct: { type: 'number', description: '当前 TACOS %(可选)' },
        // 评论/VOC
        rating: { type: 'number', description: '星级评分 1–5(可选)' },
        reviewCount: { type: 'number', description: '评论数(可选)' },
        ncxRatePct: { type: 'number', description: 'NCX 差评率 %(可选)' },
      },
    },
    avgDurationSec: 1,
    complexity: 'low',
    preferredTier: 'haiku',
    estimateCredits: () => 5,
  };

  async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
    const i = input ?? {};
    const marketplace = String(i.marketplace ?? 'US');
    const stages: Stage[] = [];
    const missing: string[] = [];

    const sellPrice = num(i.sellPrice);
    const unitCost = num(i.unitCost);
    const referralPct = num(i.referralPct) ?? DEFAULT_REFERRAL_PCT;
    const fbaFee = num(i.fbaFeePerUnit);
    const velocity = num(i.dailyUnits) ?? (num(i.last30Units) !== undefined ? round2(num(i.last30Units)! / 30) : undefined);
    const onHand = num(i.onHandUnits) ?? 0;
    const inbound = num(i.inboundUnits) ?? 0;
    const leadTime = num(i.leadTimeDays) ?? DEFAULT_LEAD_DAYS;
    const safety = num(i.safetyDays) ?? DEFAULT_SAFETY_DAYS;

    // ── 1) 利润健康 ─────────────────────────────────────────────
    let breakevenAcos: number | undefined;
    if (sellPrice !== undefined && unitCost !== undefined) {
      const referral = sellPrice * (referralPct / 100);
      const net = round2(sellPrice - unitCost - referral - (fbaFee ?? 0));
      const marginPct = round2((net / sellPrice) * 100);
      breakevenAcos = round2((net / sellPrice) * 100); // 净利率 = 保本 ACOS(广告费占比超过它就亏)
      const status: Health = net <= 0 ? 'risk' : marginPct >= 20 ? 'good' : marginPct >= 10 ? 'watch' : 'risk';
      stages.push({
        stage: '利润健康',
        status,
        metric: `单件净利 $${net}，净利率 ${pct(marginPct)}${fbaFee === undefined ? '(未含 FBA 配送费，偏高)' : ''}，保本 ACOS ${pct(breakevenAcos)}`,
        action:
          status === 'risk'
            ? net <= 0
              ? '每卖一件都在亏：必须提价 / 压采购+头程成本 / 优化尺寸降 FBA 费，否则不要投广告放量。'
              : '毛利偏薄，广告几乎没有空间。优先提价或降成本，把净利率拉到 ≥15% 再谈放量。'
            : status === 'watch'
            ? '毛利尚可但不宽裕，控制好 ACOS，别让广告吃掉利润。'
            : null,
      });
      if (fbaFee === undefined) missing.push('fbaFeePerUnit(更准的利润)');
    } else missing.push('sellPrice + unitCost(算利润/保本ACOS)');

    // ── 2) 库存 / 补货闭环（2026 FBA 费规则）────────────────────────
    if (velocity !== undefined && velocity > 0) {
      const coverDays = round2((onHand + inbound) / velocity);
      const reorderPoint = Math.ceil(velocity * (leadTime + safety)); // 触发补货的库存阈值
      const daysToReorder = round2(coverDays - (leadTime + safety));
      const targetSupplyDays = leadTime + safety + 30; // 补到 备货周期+安全+1 个月
      const reorderQty = Math.max(0, Math.ceil(velocity * targetSupplyDays - (onHand + inbound)));
      let status: Health; let action: string | null = null;
      if (coverDays < leadTime) {
        status = 'risk';
        action = `🔴 断货风险：当前可售仅 ${coverDays} 天 < 备货周期 ${leadTime} 天，等货到时大概率已断货。立即下单约 ${reorderQty} 件，并考虑空运/海外仓补救一批应急。`;
      } else if (coverDays > AGED_INV_DAYS) {
        status = 'risk';
        action = `🔴 滞销/陈货：可售 ${coverDays} 天 > ${AGED_INV_DAYS} 天，将产生陈货附加费且压死现金流。先做清货(促销/广告/捆绑/移除)，暂停补货。`;
      } else if (coverDays <= reorderPoint / velocity || daysToReorder <= 7) {
        status = 'watch';
        action = `🟠 该补货了：约 ${Math.max(0, daysToReorder)} 天后触及补货点(${reorderPoint} 件)。本周内下单约 ${reorderQty} 件(补到 ${targetSupplyDays} 天供应)。`;
      } else if (coverDays < LOW_INV_DAYS) {
        status = 'risk';
        action = `🔴 低库存费风险：可售 ${coverDays} 天 < ${LOW_INV_DAYS} 天，会被收低库存水平费(按 FNSKU)。尽快补货或调入海外仓。`;
      } else {
        status = 'good';
      }
      const peakNote = '（注：Q4 Oct–Dec 仓储费 $' + PEAK_STORAGE + '/cu.ft，是平时 $' + OFFPEAK_STORAGE + ' 的近 3 倍，旺季前别囤太满）';
      stages.push({
        stage: '库存/补货',
        status,
        metric: `可售 ${coverDays} 天(在仓 ${onHand}+在途 ${inbound})，补货点 ${reorderPoint} 件，建议补货量 ${reorderQty} 件${peakNote}`,
        action,
      });
    } else missing.push('dailyUnits 或 last30Units + onHandUnits(算补货/断货)');

    // ── 3) 广告效率闭环（投放-销售-反馈）──────────────────────────
    const acos = num(i.acosPct);
    const targetAcos = num(i.targetAcosPct) ?? DEFAULT_TARGET_ACOS;
    const tacos = num(i.tacosPct);
    if (acos !== undefined) {
      let status: Health; let action: string | null = null;
      if (breakevenAcos !== undefined && acos > breakevenAcos) {
        status = 'risk';
        action = `🔴 广告在亏钱：ACOS ${pct(acos)} > 保本 ACOS ${pct(breakevenAcos)}。砍掉烧钱无转化词、加否定词、下调高 ACOS 词出价；用 ppc_campaign_diagnosis / negative_keyword_recommender 细化。`;
      } else if (acos > targetAcos) {
        status = 'watch';
        action = `🟠 ACOS ${pct(acos)} 高于目标 ${pct(targetAcos)}：优化结构(降低效词出价、提转化页)，但还没亏到本，可边优化边维持。`;
      } else {
        status = 'good';
        action = `ACOS ${pct(acos)} ≤ 目标，且未到保本线，有放量空间：可适度加预算/拓词抢排名。`;
      }
      const tacosNote = tacos !== undefined ? `，TACOS ${pct(tacos)}${tacos > 20 ? '(过度依赖广告，需养自然位)' : tacos < 10 ? '(自然销售强，健康)' : ''}` : '';
      stages.push({ stage: '广告效率', status, metric: `ACOS ${pct(acos)} / 目标 ${pct(targetAcos)}${breakevenAcos !== undefined ? ` / 保本 ${pct(breakevenAcos)}` : ''}${tacosNote}`, action });
    } else missing.push('acosPct(算广告盈亏)');

    // ── 4) 评论 / VOC 闭环 ──────────────────────────────────────
    const rating = num(i.rating);
    const reviewCount = num(i.reviewCount);
    const ncx = num(i.ncxRatePct);
    if (rating !== undefined || reviewCount !== undefined || ncx !== undefined) {
      let status: Health = 'good'; const notes: string[] = []; const acts: string[] = [];
      if (rating !== undefined) {
        notes.push(`评分 ${rating}★`);
        if (rating < 4.2) { status = 'risk'; acts.push(`评分偏低：每提 1 星 ≈ 销量 +${Math.round(STAR_LIFT * 100)}%。用 review_mine 挖差评根因 → 改 listing/产品/包装 → 用 review_response_writer 回复差评`); }
        else if (rating < 4.5) { status = 'watch'; acts.push('评分中游，挖近期差评主题做针对性改进，争取上 4.5★'); }
      }
      if (reviewCount !== undefined && reviewCount < 20) { if (status === 'good') status = 'watch'; acts.push(`评论数仅 ${reviewCount}，转化背书不足：用 Request a Review 自动催评、配合站内 coupon 加速积累`); }
      if (ncx !== undefined && ncx > 5) { status = 'risk'; acts.push(`NCX 差评率 ${pct(ncx)} 偏高：去 Voice of the Customer 看 Root Cause，优先解决退货/质量主因`); }
      stages.push({ stage: '评论/VOC', status, metric: notes.join('，') || `NCX ${ncx !== undefined ? pct(ncx) : '—'}`, action: acts.length ? acts.join('；') : null });
    } else missing.push('rating / reviewCount / ncxRatePct(评论闭环)');

    // ── 5) 现金流 / 补货资金 ────────────────────────────────────
    if (velocity !== undefined && velocity > 0 && unitCost !== undefined) {
      const targetSupplyDays = leadTime + safety + 30;
      const reorderQty = Math.max(0, Math.ceil(velocity * targetSupplyDays - (onHand + inbound)));
      const reorderCash = round2(reorderQty * unitCost);
      stages.push({
        stage: '现金流',
        status: 'unknown',
        metric: `下一次补货 ${reorderQty} 件 × $${unitCost} ≈ 需备资金 $${reorderCash}`,
        action: reorderCash > 0 ? `提前 ${leadTime} 天准备好 $${reorderCash} 采购款；用 cashflow_runway_planner 核对现金跑道，别让补货把现金流打断。` : null,
      });
    }

    // ── 汇总：闭环健康分 + 优先级动作 + 下一轮闭环 ───────────────────
    const scored = stages.filter((s) => s.status !== 'unknown');
    const score = scored.length
      ? Math.round((scored.reduce((a, s) => a + (s.status === 'good' ? 1 : s.status === 'watch' ? 0.5 : 0), 0) / scored.length) * 100)
      : 0;
    const order: Record<Health, number> = { risk: 0, watch: 1, good: 2, unknown: 3 };
    const nextActions = stages
      .filter((s) => s.action)
      .sort((a, b) => order[a.status] - order[b.status])
      .map((s) => `[${s.stage}·${s.status}] ${s.action}`);

    const riskCount = stages.filter((s) => s.status === 'risk').length;
    const summary =
      `运营闭环健康分 ${score}/100（${riskCount} 个高风险环节）。` +
      (riskCount > 0 ? '先处理上面标 🔴 的环节，再谈放量。' : score >= 80 ? '整体健康，可推进放量/拓品。' : '无致命风险，但有可优化环节。') +
      (missing.length ? ` 补充这些数据可让体检更准：${missing.join('、')}。` : '');

    return {
      output: {
        product: i.product ? String(i.product) : undefined,
        marketplace,
        loopHealthScore: score,
        stages,
        nextActions,
        nextCycle:
          '闭环驱动下一轮：把本轮暴露的问题反推到上游——断货频发→下一轮上调安全库存/找备用供应商；广告持续亏本→回到选品/定价重估这个 SKU；评分低→在供应链/质检端改进。每周一固定复盘一次(对齐 Amazon 补货周期)。',
        summary,
      },
      creditsCharged: 5,
      provenance: {
        source: 'mixed',
        confidence: 0.85,
        note: '计算与规则判定为确定性精确结果；FBA 低库存(28天)/陈货(181天)/仓储费率等为 2026 美国站公开基线估值，海外备货周期默认 75 天。结论基于你提供的数据，未编造任何外部数字。',
        breakdown: { stages: 'real', nextActions: 'real', thresholds: 'estimated' },
      } as any,
    };
  }
}

/**
 * sku_ops_snapshot —— 运营闭环的"真实数据接口"工具。拉一个 ASIN/SKU 的真实经营快照
 * (自动汇聚已连接店铺的 订单/库存/成本/评论，每字段带来源)，产出可直接喂 ops_loop_review 的
 * opsLoopInput。让闭环体检跑在真实数据上而非手填。
 */
@Injectable()
export class SkuOpsSnapshotTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}
  definition: MCPToolDefinition = {
    name: 'sku_ops_snapshot',
    description:
      '拉取一个 ASIN/SKU 的【真实经营快照】：自动汇聚已连接 Amazon 店铺的 销量/库存/成本/评分 等真实数据，每个字段带来源标注，连不上/缺的如实标 needs_input、广告ACOS 当前为 mock。' +
      '与 ops_loop_review 搭配用：**先用本工具拉真实数据，再把返回的 opsLoopInput 喂给 ops_loop_review** 做闭环体检——这样体检基于真实店铺数据而不是手填。卖家给出 ASIN/SKU 想看"这个在卖的产品现在怎么样"时用它。',
    input_schema: {
      type: 'object',
      properties: {
        asinOrSku: { type: 'string', description: '产品的 ASIN 或 SKU' },
        leadTimeDays: { type: 'number', description: '备货周期天数(可选覆盖)' },
        safetyDays: { type: 'number', description: '安全库存天数(可选覆盖)' },
        targetAcosPct: { type: 'number', description: '目标 ACOS %(可选覆盖)' },
      },
      required: ['asinOrSku'],
    },
    avgDurationSec: 1,
    complexity: 'low',
    preferredTier: 'haiku',
    estimateCredits: () => 2,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const id = String(input?.asinOrSku ?? '').trim();
    if (!id) return { output: { error: 'asinOrSku 必填(产品的 ASIN 或 SKU)' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '缺少入参' } as any };
    const svc = this.moduleRef.get(SkuOpsSnapshotService, { strict: false });
    if (!svc) return { output: { error: '快照服务暂不可用' }, creditsCharged: 0, provenance: { source: 'unavailable', confidence: 0, note: 'service missing' } as any };
    const snap = await svc.assemble(ctx.tenantId, id, {
      leadTimeDays: num(input?.leadTimeDays),
      safetyDays: num(input?.safetyDays),
      targetAcosPct: num(input?.targetAcosPct),
    });
    return { output: snap, creditsCharged: 2, provenance: snap.provenance as any };
  }
}

/**
 * product_validation_score —— 选品 go/no-go 评分卡。把行业公认的"选品硬门槛"(2025-2026
 * 研究综合)代码化成一套确定性评分：价格甜区 $20-80、售价≥3×到岸成本、净利率≥20%、月搜索量
 * >10k、主类目 BSR<5k、日销≥10、趋势稳/升、竞争"黄金信号"(page1 有≥3 个评论<300 却月销
 * $10k+)、大牌未占 page1 70%+、卖家≤15、非受限/非IP/非强季节。给 0-100 分 + 每条 pass/fail +
 * GO/取样/NO-GO 判定。纯规则，不编造；缺的字段不计分并标出。
 */
@Injectable()
export class ProductValidationScoreTool implements MCPTool {
  definition: MCPToolDefinition = {
    name: 'product_validation_score',
    description:
      '选品 go/no-go 评分卡(纯规则)。用行业公认硬门槛给一个候选产品打分:价格甜区$20-80、售价≥3×到岸成本、净利率≥20%、月搜索量>1万、主类目BSR<5000、日销≥10、趋势、竞争黄金信号(page1有≥3个评论<300却月销$1万+)、大牌占page1<70%、卖家≤15、非受限/IP/强季节。' +
      '返回 0-100 分 + 每条 pass/fail/缺失 + GO(≥70)/取样(50-70)/NO-GO(<50) 判定 + 主要短板。卖家问"这个产品值不值得做/帮我评估这个选品/go no go"时用它。缺数据的字段会标出请补。',
    input_schema: {
      type: 'object',
      properties: {
        product: { type: 'string', description: '产品/品类名' },
        marketplace: { type: 'string' },
        sellPrice: { type: 'number', description: '预计零售价 USD' },
        landedCost: { type: 'number', description: '单件到岸成本(采购+头程+关税) USD' },
        netMarginPct: { type: 'number', description: '预计净利率 %(扣完所有费用，可选)' },
        monthlySearchVol: { type: 'number', description: '主关键词月搜索量' },
        bsr: { type: 'number', description: '主类目 Best Sellers Rank' },
        dailySales: { type: 'number', description: '头部 listing 日均销量(件)' },
        trend: { type: 'string', description: '需求趋势: up | flat | down' },
        page1Under300ReviewsCount: { type: 'number', description: 'page1 上"评论<300 却月销$1万+"的 listing 数(黄金信号)' },
        megaBrandPage1SharePct: { type: 'number', description: '大牌(Nike/Apple 等)占 page1 的比例 %' },
        sellersPerListing: { type: 'number', description: '同一 listing 的卖家数' },
        restricted: { type: 'boolean', description: '是否受限类目/有 IP 风险' },
        highSeasonalityOrReturns: { type: 'boolean', description: '是否强季节性/高退货' },
      },
    },
    avgDurationSec: 1,
    complexity: 'low',
    preferredTier: 'haiku',
    estimateCredits: () => 3,
  };

  async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
    const i = input ?? {};
    const rows: { c: string; weight: number; got: number | null; note: string }[] = [];
    const add = (c: string, weight: number, got: number | null, note: string) => rows.push({ c, weight, got, note });

    const price = num(i.sellPrice);
    const landed = num(i.landedCost);
    const margin = num(i.netMarginPct);
    const searches = num(i.monthlySearchVol);
    const bsr = num(i.bsr);
    const daily = num(i.dailySales);
    const trend = String(i.trend ?? '').toLowerCase();
    const goldSignal = num(i.page1Under300ReviewsCount);
    const mega = num(i.megaBrandPage1SharePct);
    const sellers = num(i.sellersPerListing);
    const restricted = i.restricted === true;
    const seasonal = i.highSeasonalityOrReturns === true;

    // 价格甜区 $20-80
    add('价格甜区 $20–$80', 8, price === undefined ? null : price >= 20 && price <= 80 ? 1 : (price >= 15 && price < 20) || (price > 80 && price <= 120) ? 0.5 : 0,
      price === undefined ? '缺售价' : price >= 20 && price <= 80 ? `$${price} 在甜区` : `$${price} 偏${price < 20 ? '低(费用吃利润)' : '高(决策变慢)'}`);
    // 3x 加价 / 到岸<30%
    const markup = price && landed ? round2(price / landed) : undefined;
    const landedPct = price && landed ? round2((landed / price) * 100) : undefined;
    add('售价≥3×到岸 / 到岸<30%', 12, markup === undefined ? null : markup >= 3 || (landedPct ?? 99) < 30 ? 1 : markup >= 2.5 ? 0.5 : 0,
      markup === undefined ? '缺售价或到岸成本' : `加价 ${markup}×，到岸占 ${landedPct}%`);
    // 净利率 ≥20%
    add('净利率 ≥20%', 14, margin === undefined ? null : margin >= 25 ? 1 : margin >= 20 ? 0.85 : margin >= 15 ? 0.5 : 0,
      margin === undefined ? '缺净利率(可先用 fba_profit_calculator 算)' : `净利率 ${margin}%`);
    // 月搜索量 >10k
    add('月搜索量 >1万', 10, searches === undefined ? null : searches >= 10000 ? 1 : searches >= 5000 ? 0.5 : 0.2,
      searches === undefined ? '缺搜索量' : `${searches}/月`);
    // BSR <5000
    add('主类目 BSR <5000', 8, bsr === undefined ? null : bsr < 5000 ? 1 : bsr < 20000 ? 0.5 : 0,
      bsr === undefined ? '缺 BSR' : `BSR ${bsr}`);
    // 日销 ≥10
    add('头部日销 ≥10 件', 8, daily === undefined ? null : daily >= 10 ? 1 : daily >= 5 ? 0.5 : 0,
      daily === undefined ? '缺日销' : `日销 ${daily}`);
    // 趋势
    add('需求趋势 稳定/上升', 6, trend ? (trend === 'up' ? 1 : trend === 'flat' ? 0.6 : 0) : null, trend ? `趋势 ${trend}` : '缺趋势');
    // 竞争黄金信号
    add('竞争黄金信号(≥3 弱竞品高销)', 12, goldSignal === undefined ? null : goldSignal >= 3 ? 1 : goldSignal >= 1 ? 0.5 : 0,
      goldSignal === undefined ? '缺黄金信号数据' : `${goldSignal} 个 page1 弱竞品(评论<300 月销$1万+)`);
    // 大牌占比 <70%
    add('大牌未垄断 page1(<70%)', 10, mega === undefined ? null : mega < 50 ? 1 : mega < 70 ? 0.5 : 0,
      mega === undefined ? '缺大牌占比' : `大牌占 ${mega}%`);
    // 卖家 ≤15
    add('单 listing 卖家 ≤15', 5, sellers === undefined ? null : sellers <= 15 ? 1 : sellers <= 25 ? 0.4 : 0,
      sellers === undefined ? '缺卖家数' : `${sellers} 卖家`);
    // 非强季节/高退货
    add('非强季节/高退货', 3, i.highSeasonalityOrReturns === undefined ? null : seasonal ? 0 : 1, seasonal ? '强季节/高退货(红旗)' : '正常');

    const scored = rows.filter((r) => r.got !== null);
    const totalW = scored.reduce((a, r) => a + r.weight, 0);
    const gotW = scored.reduce((a, r) => a + r.weight * (r.got as number), 0);
    const score = totalW ? Math.round((gotW / totalW) * 100) : 0;
    const coverage = Math.round((scored.length / rows.length) * 100);

    // 硬性 NO-GO 红旗
    const hardBlocks: string[] = [];
    if (restricted) hardBlocks.push('受限类目/IP 风险 → 直接放弃');
    if ((mega ?? 0) >= 70 && (margin ?? 99) < 20) hardBlocks.push('大牌垄断 page1 ≥70% 且利润<20% → 红海，放弃');

    let verdict: string;
    if (hardBlocks.length) verdict = 'NO-GO（命中硬性红旗）';
    else if (scored.length < 4) verdict = '数据不足，先补关键数据再判（至少给 售价/到岸成本/搜索量/竞争）';
    else if (score >= 70) verdict = 'GO（进入样品/小批量测试）';
    else if (score >= 50) verdict = '取样观察（边际，命中部分门槛，需补强短板）';
    else verdict = 'NO-GO（未达硬门槛，建议换品）';

    const weakest = scored.filter((r) => (r.got as number) < 0.6).sort((a, b) => b.weight - a.weight).slice(0, 3).map((r) => `${r.c}（${r.note}）`);
    const missing = rows.filter((r) => r.got === null).map((r) => r.c);

    return {
      output: {
        product: i.product ? String(i.product) : undefined,
        score,
        coverage: `${coverage}%（已评 ${scored.length}/${rows.length} 条）`,
        verdict,
        hardBlocks,
        criteria: rows.map((r) => ({ 项: r.c, 权重: r.weight, 得分: r.got === null ? '缺数据' : `${Math.round((r.got as number) * 100)}%`, 说明: r.note })),
        topWeaknesses: weakest,
        missingData: missing,
        rulesNote: '门槛来源：2025-2026 选品研究综合(价格甜区$20-80、3×加价、净利≥20%、搜索>1万、BSR<5k、黄金信号、大牌<70%)。',
      },
      creditsCharged: 3,
      provenance: { source: 'estimated', confidence: 0.8, note: '基于行业公认硬门槛的确定性评分；输入数据需你/选品工具提供，门槛为通用基线，最终结合品类判断。未编造数据。' } as any,
    };
  }
}

/** 运营闭环工具注册导出 */
export const ECOMMERCE_LOOP_TOOLS = [OpsLoopReviewTool, SkuOpsSnapshotTool, ProductValidationScoreTool] as const;
