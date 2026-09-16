/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — deep secondary tables.
//
// Populates the *child* tables that the earlier streams skipped, so every
// detail page renders something instead of "暂无数据":
//   - OpportunityNiche / AsinSnapshot / OpportunityBrief / NicheScoreSnapshot
//     / OpportunityWatchlistItem
//   - KeywordTerm / KeywordCluster / KeywordTracker / KeywordRankSnapshot
//   - Review / ReviewTheme / ReviewThemeReport
//   - PpcGoal / PpcDecision
//   - SkuCostProfile / SkuProfitSnapshot / ProfitAnomaly
//   - ListingDraft
//   - StatusIncident / A2aSession / A2aMessage / McpServerSession
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient } from '@prisma/client';

function stableUuid(tenantId: string, slug: string): string {
  const ns = tenantId.replace(/-/g, '').slice(0, 8);
  let h1 = 0x811c9dc5;
  let h2 = 0xdeadbeef;
  for (let i = 0; i < slug.length; i++) {
    h1 ^= slug.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= slug.charCodeAt(i);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (
    `${ns}-${(h1 >>> 16).toString(16).padStart(4, '0')}-` +
    `${(h1 & 0xffff).toString(16).padStart(4, '0')}-` +
    `${(h2 >>> 16).toString(16).padStart(4, '0')}-` +
    `${((h2 & 0xffff).toString(16).padStart(4, '0') + slug.length.toString(16).padStart(8, '0')).slice(0, 12)}`
  );
}

const D = () => new Date();
const daysAgo = (n: number) => new Date(D().getTime() - n * 86400_000);
const hoursAgo = (n: number) => new Date(D().getTime() - n * 3600_000);
const minsAgo = (n: number) => new Date(D().getTime() - n * 60_000);

// ─── Niche templates per scan ─────────────────────────────────────────────
const NICHE_TEMPLATES: Record<
  string,
  ReadonlyArray<{
    label: string;
    overall: number;
    demand: number;
    competition: number;
    seasonality: number;
    barrier: number;
    rationale: string;
    asins: ReadonlyArray<{
      asin: string;
      title: string;
      bsr: number;
      priceCents: number;
      reviews: number;
      rating: number;
    }>;
    pain: ReadonlyArray<string>;
    usp: ReadonlyArray<string>;
  }>
> = {
  'scan-yoga-mats': [
    {
      label: 'Eco-Friendly Cork Yoga Mats',
      overall: 78,
      demand: 82,
      competition: 64,
      seasonality: 45,
      barrier: 72,
      rationale:
        '可持续材料 + 高溢价。BSR 30k-80k 区间内品牌稀疏，欧美瑜伽社群对软木材质需求稳定增长（搜索量 18M 同比 +24%）。',
      asins: [
        { asin: 'B0CORKMAT01', title: 'Yoloha Native Cork Yoga Mat 6mm', bsr: 4123, priceCents: 8800, reviews: 3214, rating: 4.7 },
        { asin: 'B0CORKMAT02', title: 'Gurus Cork Yoga Mat Eco', bsr: 12894, priceCents: 6500, reviews: 1820, rating: 4.5 },
        { asin: 'B0CORKMAT03', title: 'Heathyoga Pro Cork Mat', bsr: 33412, priceCents: 5400, reviews: 488, rating: 4.4 },
      ],
      pain: ['较重 (>3kg)', '价格门槛高于 PVC 同类', '边缘磨损快'],
      usp: ['防滑性能 +30%', '终生质保', '可回收认证'],
    },
    {
      label: 'Foldable Travel Yoga Mats',
      overall: 65,
      demand: 71,
      competition: 78,
      seasonality: 38,
      barrier: 55,
      rationale: '差旅人群明确，但红海。TPE 折叠款最近 60d 流量上升 12%。',
      asins: [
        { asin: 'B0FOLDMAT01', title: 'Khataland YoFoMat Travel Yoga', bsr: 8920, priceCents: 4900, reviews: 5601, rating: 4.5 },
        { asin: 'B0FOLDMAT02', title: 'Manduka eKO Superlite Foldable', bsr: 1893, priceCents: 4500, reviews: 12044, rating: 4.6 },
      ],
      pain: ['折叠后留有折痕', '比标准款薄'],
      usp: ['无折痕折叠工艺', '配收纳袋'],
    },
    {
      label: 'Extra-Long Yoga Mats (84")',
      overall: 71,
      demand: 60,
      competition: 48,
      seasonality: 32,
      barrier: 68,
      rationale: '身高 >185cm 用户细分,长款供给少,review/BSR 比偏低预示利润空间。',
      asins: [
        { asin: 'B0LONGMAT01', title: 'Hatha Pad Extra Long Yoga Mat 84"', bsr: 18223, priceCents: 7200, reviews: 932, rating: 4.6 },
        { asin: 'B0LONGMAT02', title: 'Square36 Giant Yoga Mat', bsr: 22134, priceCents: 9900, reviews: 4012, rating: 4.7 },
      ],
      pain: ['配送麻烦 (不可折叠)', '价格贵'],
      usp: ['真 84" 长度,瑜伽 + 普拉提两用', '送固定带'],
    },
  ],
  'scan-knife-blocks': [
    {
      label: 'Damascus Chef Knife + Block Set',
      overall: 74,
      demand: 76,
      competition: 67,
      seasonality: 48,
      barrier: 75,
      rationale: '送礼场景 + 高客单价。BSR 集中在 12-25 USD 价位段但 80 USD+ 套装 review velocity 仍可观。',
      asins: [
        { asin: 'B0DAMA0001', title: 'Yatoshi 16-Piece Damascus Knife Block Set', bsr: 2841, priceCents: 12999, reviews: 7822, rating: 4.5 },
        { asin: 'B0DAMA0002', title: 'Imarku Damascus 14-Piece Block Set', bsr: 9012, priceCents: 9999, reviews: 1432, rating: 4.6 },
        { asin: 'B0DAMA0003', title: 'Mosfiata 9-Piece German Steel Block', bsr: 14920, priceCents: 7999, reviews: 6011, rating: 4.4 },
      ],
      pain: ['烧手柄', '钢材标号混淆 (VG10 vs 7Cr17)'],
      usp: ['真 VG10 67 层钢', '终身免费打磨'],
    },
    {
      label: 'Magnetic Knife Strip Holders',
      overall: 62,
      demand: 65,
      competition: 71,
      seasonality: 28,
      barrier: 42,
      rationale: '小厨房场景,SKU 标准化好,但低单价高竞争。',
      asins: [
        { asin: 'B0MAGN0001', title: 'Modern Innovations Magnetic Strip 16"', bsr: 1023, priceCents: 1899, reviews: 18243, rating: 4.6 },
        { asin: 'B0MAGN0002', title: 'Coninx Magnetic Knife Holder', bsr: 4892, priceCents: 2299, reviews: 7011, rating: 4.5 },
      ],
      pain: ['磁力随时间衰减', '螺丝孔位不通用'],
      usp: ['10 年磁力质保', '免打孔贴胶安装'],
    },
  ],
  'scan-pet-orthopedic-bed': [
    {
      label: 'Memory Foam Orthopedic Dog Bed (Large)',
      overall: 81,
      demand: 88,
      competition: 70,
      seasonality: 35,
      barrier: 65,
      rationale: '老龄犬刚需,review velocity 高,但前 5 名占 60% 流量,垂直差异化空间在材质 + 防尿。',
      asins: [
        { asin: 'B0DOGB0001', title: 'Big Barker 7" Pillow Top Orthopedic', bsr: 412, priceCents: 19999, reviews: 23194, rating: 4.7 },
        { asin: 'B0DOGB0002', title: 'PetFusion Ultimate Dog Bed', bsr: 1102, priceCents: 13999, reviews: 17822, rating: 4.6 },
        { asin: 'B0DOGB0003', title: 'Furhaven Orthopedic Sofa Bed XL', bsr: 2204, priceCents: 8999, reviews: 84321, rating: 4.5 },
      ],
      pain: ['内胆压扁后无法恢复', '尿液渗透污染'],
      usp: ['可拆洗防水内胆', '10 年凹陷保修'],
    },
    {
      label: 'Cooling Gel Dog Bed (Summer)',
      overall: 68,
      demand: 75,
      competition: 60,
      seasonality: 78,
      barrier: 48,
      rationale: '夏季强季节性,但毛利好。',
      asins: [
        { asin: 'B0DOGB0004', title: 'K&H Pet Products Cooling Mat M', bsr: 3294, priceCents: 4500, reviews: 9211, rating: 4.4 },
        { asin: 'B0DOGB0005', title: 'The Green Pet Shop Self Cooling', bsr: 1893, priceCents: 5800, reviews: 14201, rating: 4.5 },
      ],
      pain: ['咬破渗液', '凉感衰减快'],
      usp: ['食品级凝胶 + 防咬层', '凉感 8 小时'],
    },
  ],
  'scan-air-purifier-de': [
    {
      label: 'Schlafzimmer Luftreiniger HEPA',
      overall: 70,
      demand: 80,
      competition: 65,
      seasonality: 55,
      barrier: 70,
      rationale: 'DE 市场夜间静音 < 25dB 设备 supply gap, BSR Top 20 全部 > 30dB。',
      asins: [
        { asin: 'B0AIRDE001', title: 'LEVOIT Luftreiniger Core 300', bsr: 124, priceCents: 8999, reviews: 41023, rating: 4.7 },
        { asin: 'B0AIRDE002', title: 'Philips AC0820/10 HEPA', bsr: 893, priceCents: 11999, reviews: 7012, rating: 4.5 },
      ],
      pain: ['夜间风噪 > 35dB 影响睡眠', '滤芯每 6 个月需更换 ~80 EUR'],
      usp: ['真 22dB 静音模式', '可水洗 HEPA 终身'],
    },
  ],
  'scan-eco-water-bottle': [
    {
      label: 'Insulated Stainless Steel Bottles 32oz',
      overall: 60,
      demand: 78,
      competition: 88,
      seasonality: 30,
      barrier: 35,
      rationale: '红海中红海,但仍有 motivational text + lid 配色细分。',
      asins: [
        { asin: 'B0WATER001', title: 'IRON FLASK Sports Water Bottle 32oz', bsr: 23, priceCents: 2999, reviews: 220034, rating: 4.7 },
        { asin: 'B0WATER002', title: 'Hydro Flask Wide Mouth 32oz', bsr: 81, priceCents: 4495, reviews: 88234, rating: 4.7 },
      ],
      pain: ['杯口刮嘴', '油漆易掉'],
      usp: ['粉末喷涂 5 层耐磨', '5 年漏水保修'],
    },
  ],
};

const KEYWORD_CLUSTERS: ReadonlyArray<{
  slug: string;
  label: string;
  theme: string;
  narrative: string;
  marketplace: string;
  terms: ReadonlyArray<{
    term: string;
    searchVolume: number;
    cpcCents: number;
    competition: number;
    intent: string;
  }>;
}> = [
  {
    slug: 'cl-cork-yoga',
    label: 'Cork yoga',
    theme: 'Eco yoga mat material',
    narrative: '软木 + 环保关键词集群,搜索量较稳,适合 SEO 长尾。',
    marketplace: 'US',
    terms: [
      { term: 'cork yoga mat', searchVolume: 24500, cpcCents: 120, competition: 0.55, intent: 'commercial' },
      { term: 'eco yoga mat', searchVolume: 18900, cpcCents: 95, competition: 0.48, intent: 'commercial' },
      { term: 'best cork yoga mat 6mm', searchVolume: 6700, cpcCents: 110, competition: 0.42, intent: 'commercial' },
      { term: 'non slip yoga mat', searchVolume: 81000, cpcCents: 130, competition: 0.62, intent: 'commercial' },
    ],
  },
  {
    slug: 'cl-damascus-knife',
    label: 'Damascus chef knife',
    theme: 'Damascus knife sets',
    narrative: '高客单送礼场景,送男友 / 送爸爸细分流量大。',
    marketplace: 'US',
    terms: [
      { term: 'damascus chef knife set', searchVolume: 14300, cpcCents: 220, competition: 0.51, intent: 'commercial' },
      { term: 'japanese damascus knife', searchVolume: 9800, cpcCents: 180, competition: 0.45, intent: 'commercial' },
      { term: 'damascus knife block set', searchVolume: 8200, cpcCents: 250, competition: 0.58, intent: 'commercial' },
    ],
  },
  {
    slug: 'cl-orthopedic-dog',
    label: 'Orthopedic dog bed',
    theme: 'Memory foam dog beds',
    narrative: '老龄犬护理 + 大型犬两个细分都有 long-tail 潜力。',
    marketplace: 'US',
    terms: [
      { term: 'orthopedic dog bed large', searchVolume: 27300, cpcCents: 140, competition: 0.6, intent: 'commercial' },
      { term: 'memory foam dog bed', searchVolume: 33900, cpcCents: 135, competition: 0.65, intent: 'commercial' },
      { term: 'dog bed for senior dogs', searchVolume: 12200, cpcCents: 145, competition: 0.5, intent: 'commercial' },
    ],
  },
  {
    slug: 'cl-luftreiniger-de',
    label: 'Luftreiniger Schlafzimmer',
    theme: 'DE bedroom air purifier',
    narrative: 'DE 卧室静音空气净化器关键词,nights < 25dB 是关键差异化。',
    marketplace: 'DE',
    terms: [
      { term: 'luftreiniger schlafzimmer', searchVolume: 22000, cpcCents: 180, competition: 0.52, intent: 'commercial' },
      { term: 'leiser luftreiniger nacht', searchVolume: 4500, cpcCents: 160, competition: 0.4, intent: 'commercial' },
    ],
  },
];

// SKU profile + multi-period profit snapshots
const SKU_PROFILES: ReadonlyArray<{
  slug: string;
  sku: string;
  unitCogsCents: number;
  inboundCostCents: number;
  packagingCostCents: number;
  otherCostCents: number;
}> = [
  { slug: 'sku-yoga-cork-6mm', sku: 'YOGA-CORK-6MM', unitCogsCents: 1820, inboundCostCents: 240, packagingCostCents: 180, otherCostCents: 120 },
  { slug: 'sku-knife-damascus-16', sku: 'KNIFE-DAMASCUS-16PC', unitCogsCents: 3650, inboundCostCents: 520, packagingCostCents: 420, otherCostCents: 220 },
  { slug: 'sku-dogbed-ortho-xl', sku: 'DOGBED-ORTHO-XL', unitCogsCents: 4520, inboundCostCents: 680, packagingCostCents: 380, otherCostCents: 150 },
  { slug: 'sku-air-bedroom-22db', sku: 'AIR-BED-22DB', unitCogsCents: 5500, inboundCostCents: 820, packagingCostCents: 450, otherCostCents: 280 },
  { slug: 'sku-water-bottle-32', sku: 'WATER-BTL-32OZ', unitCogsCents: 410, inboundCostCents: 88, packagingCostCents: 60, otherCostCents: 25 },
];

const PPC_DECISION_TEMPLATES = [
  { action: 'bidUp' as const, target: 'KW-MAIN', delta: { fromCents: 110, toCents: 145 }, risk: 'low' as const, rationale: '该 KW 近 7d 转化率 4.2%,远高于 campaign 均值 1.8%,建议上调 30%' },
  { action: 'bidDown' as const, target: 'KW-BROAD', delta: { fromCents: 220, toCents: 130 }, risk: 'low' as const, rationale: 'broad match ACOS 86% > 目标 35%,降 40%' },
  { action: 'pauseKeyword' as const, target: 'KW-IRREL', delta: { reason: 'no_conv_7d_high_spend' }, risk: 'med' as const, rationale: '该 KW 30 次点击 0 转化 + 已 spend $42,暂停' },
  { action: 'addNegative' as const, target: 'KW-NEG', delta: { negativeKw: 'cheap' }, risk: 'low' as const, rationale: '"cheap" 流量持续低质,加入精确否定' },
  { action: 'dayparting' as const, target: 'CAMP-OVERALL', delta: { pauseHours: [0, 1, 2, 3, 4] }, risk: 'high' as const, rationale: '夜间 0-4 点 spend 占 18%,但转化仅 3%,夜间暂停' },
];

const A2A_PROMPTS = [
  { user: '帮我跑一次 yoga mat 选品扫描', assistant: '已为你创建扫描 #scan-yoga-mats,预计 2 分钟完成。' },
  { user: '上个 scan 的 top niche 给一份 brief', assistant: 'OK,正在为 Eco-Friendly Cork Yoga Mats 生成 brief,内含 avatar / pain points / USP。' },
  { user: 'Sync inventory from amazon', assistant: '已触发 amazon_sync_inventory action,大约 30 秒。' },
];

interface Ctx { tenantId: string; userId: string }

export async function seedDeep(prisma: PrismaClient, ctx: Ctx): Promise<void> {
  console.log(`[deep] starting`);

  // 1. OpportunityNiche + AsinSnapshot + Brief + ScoreSnapshot + Watchlist
  let nicheCount = 0, asinCount = 0, briefCount = 0, scoreCount = 0, watchCount = 0;
  for (const [scanSlug, niches] of Object.entries(NICHE_TEMPLATES)) {
    const scanId = stableUuid(ctx.tenantId, scanSlug);
    const scanExists = await prisma.opportunityScan.findUnique({ where: { id: scanId } }).catch(() => null);
    if (!scanExists) {
      console.log(`  [deep] scan ${scanSlug} not found, skipping`);
      continue;
    }
    for (let ni = 0; ni < niches.length; ni++) {
      const n = niches[ni];
      const nicheId = stableUuid(ctx.tenantId, `${scanSlug}-niche-${ni}`);
      try {
        // ASIN snapshots
        const asinIds: string[] = [];
        for (let ai = 0; ai < n.asins.length; ai++) {
          const a = n.asins[ai];
          const asinSnapId = stableUuid(ctx.tenantId, `${scanSlug}-${ni}-asin-${ai}`);
          await prisma.asinSnapshot.upsert({
            where: { id: asinSnapId },
            create: {
              id: asinSnapId,
              tenantId: ctx.tenantId,
              scanId,
              asin: a.asin,
              title: a.title,
              bsr: a.bsr,
              priceCents: a.priceCents,
              reviewCount: a.reviews,
              rating: a.rating,
              estimatedRevenueCents: Math.round((a.priceCents * 12000) / Math.max(a.bsr, 100)),
              takenAt: daysAgo(2),
            },
            update: { bsr: a.bsr, priceCents: a.priceCents, reviewCount: a.reviews, rating: a.rating },
          });
          asinIds.push(asinSnapId);
          asinCount++;
        }
        // Niche — scores written on the canonical 0..1 scale (see
        // opportunity-finder.service.ts top-of-file note). Template values are
        // 0..100 ints for readability; we divide here.
        await prisma.opportunityNiche.upsert({
          where: { id: nicheId },
          create: {
            id: nicheId,
            tenantId: ctx.tenantId,
            scanId,
            label: n.label,
            asinIds,
            scoreOverall: n.overall / 100,
            scoreDemand: n.demand / 100,
            scoreCompetition: n.competition / 100,
            scoreSeasonality: n.seasonality / 100,
            scoreBarrier: n.barrier / 100,
            rationale: n.rationale,
            createdAt: daysAgo(2),
          },
          update: { scoreOverall: n.overall / 100, rationale: n.rationale },
        });
        nicheCount++;

        // Brief
        const briefId = stableUuid(ctx.tenantId, `${scanSlug}-${ni}-brief`);
        await prisma.opportunityBrief.upsert({
          where: { id: briefId },
          create: {
            id: briefId,
            tenantId: ctx.tenantId,
            nicheId,
            avatar: {
              persona: '25-45 岁城市瑜伽 / 健身爱好者',
              income: '$50k-$120k',
              motivations: ['环保', '健康', '送礼'],
              channels: ['Instagram', 'YouTube'],
            },
            painPoints: n.pain,
            competitorWeaknesses: ['客服响应慢', '保修条款不清晰', '包装不防潮'],
            recommendedUSPs: n.usp,
            generatedAt: daysAgo(1),
          },
          update: { painPoints: n.pain, recommendedUSPs: n.usp },
        });
        briefCount++;

        // ScoreSnapshots (3 days) — also on canonical 0..1 scale.
        for (let d = 0; d < 3; d++) {
          const snapId = stableUuid(ctx.tenantId, `${scanSlug}-${ni}-score-${d}`);
          const drift = (d - 1) * 0.02; // ±2pp on 0..1 scale
          const clamp = (v: number) => Math.max(0, Math.min(1, v));
          await prisma.nicheScoreSnapshot.upsert({
            where: { id: snapId },
            create: {
              id: snapId,
              tenantId: ctx.tenantId,
              nicheId,
              demand: clamp(n.demand / 100 + drift),
              competition: clamp(n.competition / 100 - drift),
              margin: clamp(1 - n.competition / 100 + drift),
              trend: clamp(n.demand / 100 - drift),
              seasonality: clamp(n.seasonality / 100),
              total: clamp(n.overall / 100 + drift),
              snappedAt: daysAgo(d),
            },
            update: { total: clamp(n.overall / 100 + drift) },
          });
          scoreCount++;
        }

        // Watchlist (only top niche per scan)
        if (ni === 0) {
          try {
            await prisma.opportunityWatchlistItem.upsert({
              where: { tenantId_nicheId: { tenantId: ctx.tenantId, nicheId } },
              create: {
                tenantId: ctx.tenantId,
                nicheId,
                note: '高分 niche · 已加入观察',
                alertsEnabled: true,
                addedAt: daysAgo(1),
              },
              update: { alertsEnabled: true },
            });
            watchCount++;
          } catch { /* ignore */ }
        }
      } catch (e: any) {
        console.warn(`  [deep] niche skip ${scanSlug}/${ni}: ${e.message}`);
      }
    }
  }
  console.log(`  [deep] OF: ${nicheCount} niches, ${asinCount} ASIN snapshots, ${briefCount} briefs, ${scoreCount} score snaps, ${watchCount} watchlist`);

  // 2. KeywordCluster + KeywordTerm + KeywordTracker + KeywordRankSnapshot
  let clusterCount = 0, termCount = 0, trackerCount = 0, rankCount = 0;
  for (const cl of KEYWORD_CLUSTERS) {
    try {
      const clusterId = stableUuid(ctx.tenantId, `kw-cluster-${cl.slug}`);
      await prisma.keywordCluster.upsert({
        where: { id: clusterId },
        create: {
          id: clusterId,
          tenantId: ctx.tenantId,
          label: cl.label,
          theme: cl.theme,
          narrative: cl.narrative,
          termCount: cl.terms.length,
          createdAt: daysAgo(5),
        },
        update: { termCount: cl.terms.length, narrative: cl.narrative },
      });
      clusterCount++;

      const termIds: string[] = [];
      for (let ti = 0; ti < cl.terms.length; ti++) {
        const t = cl.terms[ti];
        try {
          const created = await prisma.keywordTerm.upsert({
            where: { tenantId_term_marketplace: { tenantId: ctx.tenantId, term: t.term, marketplace: cl.marketplace } },
            create: {
              tenantId: ctx.tenantId,
              term: t.term,
              marketplace: cl.marketplace,
              searchVolume: t.searchVolume,
              cpcCents: t.cpcCents,
              competition: t.competition,
              intent: t.intent,
              clusterId,
              createdAt: daysAgo(5),
            },
            update: { searchVolume: t.searchVolume, cpcCents: t.cpcCents, clusterId },
          });
          termIds.push(created.id);
          termCount++;
        } catch (e: any) {
          console.warn(`  [deep] kw term skip ${t.term}: ${e.message}`);
        }
      }

      // Tracker for the first ASIN in scan
      if (termIds.length > 0) {
        const trackerId = stableUuid(ctx.tenantId, `kw-tracker-${cl.slug}`);
        const trackerAsin = cl.slug.includes('cork') ? 'B0CORKMAT01' : cl.slug.includes('damascus') ? 'B0DAMA0001' : cl.slug.includes('dog') ? 'B0DOGB0001' : 'B0AIRDE001';
        await prisma.keywordTracker.upsert({
          where: { id: trackerId },
          create: {
            id: trackerId,
            tenantId: ctx.tenantId,
            asin: trackerAsin,
            marketplace: cl.marketplace,
            keywordTermIds: termIds,
            frequency: 'daily',
            createdAt: daysAgo(4),
          },
          update: { keywordTermIds: termIds },
        });
        trackerCount++;

        // 7 days of rank snapshots per term
        for (const termId of termIds) {
          for (let d = 0; d < 7; d++) {
            const snapId = stableUuid(ctx.tenantId, `kw-rank-${cl.slug}-${termId.slice(-6)}-d${d}`);
            const rank = 10 + Math.floor((((cl.slug.length + d * 7) % 20) + (termId.length % 5)));
            await prisma.keywordRankSnapshot.upsert({
              where: { id: snapId },
              create: {
                id: snapId,
                tenantId: ctx.tenantId,
                trackerId,
                keywordTermId: termId,
                rank,
                page: Math.ceil(rank / 16),
                isOrganic: d % 3 !== 0,
                isSponsored: d % 3 === 0,
                takenAt: daysAgo(d),
              },
              update: { rank },
            });
            rankCount++;
          }
        }
      }
    } catch (e: any) {
      console.warn(`  [deep] cluster skip ${cl.slug}: ${e.message}`);
    }
  }
  console.log(`  [deep] Keywords: ${clusterCount} clusters, ${termCount} terms, ${trackerCount} trackers, ${rankCount} rank snaps`);

  // 3. Reviews + ReviewTheme + ReviewThemeReport
  let reviewCount = 0, themeCount = 0, reportCount = 0;
  const FOCUS_ASINS = ['B0CORKMAT01', 'B0DAMA0001', 'B0DOGB0001'];
  const REVIEW_SAMPLES: ReadonlyArray<{ rating: number; title: string; body: string; sentiment: string }> = [
    { rating: 5, title: 'Best mat I have ever used', body: 'The grip is amazing even when I sweat. Cork smell faded in 2 days. Worth every penny.', sentiment: 'positive' },
    { rating: 4, title: 'Solid but heavy', body: 'Excellent material but at 3.2kg this is not for travel. Get a TPE for that.', sentiment: 'mixed' },
    { rating: 2, title: 'Edge already peeling', body: 'After 2 weeks the edges started to peel. Probably a QC issue.', sentiment: 'negative' },
    { rating: 5, title: 'Great gift', body: 'Bought as a gift for my dad. He loved the knife set, comes in a beautiful box.', sentiment: 'positive' },
    { rating: 3, title: 'Sharp but heavy', body: 'Knives are razor sharp but very heavy for everyday use. Block looks great.', sentiment: 'mixed' },
    { rating: 1, title: 'Handle broke off', body: 'After 3 months the handle of the chef knife came loose. Disappointed.', sentiment: 'negative' },
    { rating: 5, title: 'Old dog loves it', body: 'My 13yo Lab finally sleeps through the night. Worth the price.', sentiment: 'positive' },
    { rating: 4, title: 'Smells when new', body: 'Strong chemical smell first few days but my dog loves it.', sentiment: 'mixed' },
  ];
  for (const asin of FOCUS_ASINS) {
    const themeIds: string[] = [];
    const reviewIds: string[] = [];
    for (let i = 0; i < REVIEW_SAMPLES.length; i++) {
      const r = REVIEW_SAMPLES[i];
      try {
        const reviewId = stableUuid(ctx.tenantId, `review-${asin}-${i}`);
        await prisma.review.upsert({
          where: { id: reviewId },
          create: {
            id: reviewId,
            tenantId: ctx.tenantId,
            asin,
            marketplace: 'US',
            rating: r.rating,
            title: r.title,
            body: r.body,
            verifiedPurchase: true,
            helpfulVotes: Math.max(0, (50 - i * 3) + (asin.length % 7)),
            postedAt: daysAgo(i * 2 + 1),
            sentiment: r.sentiment,
            emotion: r.rating >= 4 ? 'joy' : r.rating <= 2 ? 'frustration' : 'mixed',
          },
          update: { sentiment: r.sentiment },
        });
        reviewIds.push(reviewId);
        reviewCount++;
      } catch (e: any) {
        console.warn(`  [deep] review skip ${asin}-${i}: ${e.message}`);
      }
    }
    // Themes
    const themesForAsin = [
      { kind: 'pain', label: 'Edge peeling / wear', summary: '边缘起皮是 cork mat 的最大投诉,建议加强热压工艺' },
      { kind: 'praise', label: 'Excellent grip', summary: '即使湿汗也防滑是核心 USP' },
      { kind: 'pain', label: 'Initial smell', summary: '前 2-3 天有橡胶味,影响首次体验' },
    ];
    for (let ti = 0; ti < themesForAsin.length; ti++) {
      const t = themesForAsin[ti];
      try {
        const themeId = stableUuid(ctx.tenantId, `theme-${asin}-${ti}`);
        await prisma.reviewTheme.upsert({
          where: { id: themeId },
          create: {
            id: themeId,
            tenantId: ctx.tenantId,
            asin,
            label: t.label,
            kind: t.kind,
            supportCount: Math.max(3, REVIEW_SAMPLES.length - ti * 2),
            exemplarReviewIds: reviewIds.slice(0, 3),
            summary: t.summary,
            createdAt: daysAgo(1),
          },
          update: { supportCount: Math.max(3, REVIEW_SAMPLES.length - ti * 2) },
        });
        themeIds.push(themeId);
        themeCount++;
      } catch (e: any) {
        console.warn(`  [deep] theme skip ${asin}-${ti}: ${e.message}`);
      }
    }
    // ReviewThemeReport
    try {
      const reportId = stableUuid(ctx.tenantId, `report-${asin}`);
      await prisma.reviewThemeReport.upsert({
        where: { id: reportId },
        create: {
          id: reportId,
          tenantId: ctx.tenantId,
          asin,
          marketplace: 'US',
          themeIds,
          overallSentiment: 'mixed-positive',
          narrative: `${asin} 综合 ${REVIEW_SAMPLES.length} 条评论,正面/中性/负面 = 4/2/2,主要痛点是边缘起皮与初始气味,核心 USP 是出色防滑性。建议下个版本加强热压工艺。`,
          generatedAt: daysAgo(0.5),
        },
        update: { themeIds, overallSentiment: 'mixed-positive' },
      });
      reportCount++;
    } catch (e: any) {
      console.warn(`  [deep] report skip ${asin}: ${e.message}`);
    }
  }
  console.log(`  [deep] Reviews: ${reviewCount} reviews, ${themeCount} themes, ${reportCount} reports`);

  // 4. PpcGoal + PpcDecision
  let goalCount = 0, decisionCount = 0;
  const goalSpecs = [
    { slug: 'goal-cork-yoga', campaign: 'yoga-mat-cork-2026q2', objective: 'acos' as const, target: 0.30 },
    { slug: 'goal-knife-block', campaign: 'damascus-knife-block-q2', objective: 'sales' as const, target: 5000 },
    { slug: 'goal-dogbed-tos', campaign: 'orthopedic-dog-bed-q2', objective: 'tos' as const, target: 0.15 },
    { slug: 'goal-purifier-de', campaign: 'luftreiniger-de-q2', objective: 'acos' as const, target: 0.35 },
  ];
  for (const g of goalSpecs) {
    try {
      const goalId = stableUuid(ctx.tenantId, g.slug);
      const campaignId = stableUuid(ctx.tenantId, `camp-${g.slug}`);
      await prisma.ppcGoal.upsert({
        where: { id: goalId },
        create: {
          id: goalId,
          tenantId: ctx.tenantId,
          campaignId,
          objective: g.objective,
          target: g.target,
          guardrails: { maxDailyBudgetCents: 5000, maxBidCents: 350 },
          status: 'active',
          lastRunAt: hoursAgo(6),
          createdAt: daysAgo(14),
        },
        update: { status: 'active', lastRunAt: hoursAgo(6) },
      });
      goalCount++;
      // Decisions
      for (let di = 0; di < PPC_DECISION_TEMPLATES.length; di++) {
        const t = PPC_DECISION_TEMPLATES[di];
        const decisionId = stableUuid(ctx.tenantId, `${g.slug}-dec-${di}`);
        const status = di === 0 ? 'applied' : di === 1 ? 'approved' : di === 2 ? 'pending' : di === 3 ? 'rejected' : 'pending';
        try {
          await prisma.ppcDecision.upsert({
            where: { id: decisionId },
            create: {
              id: decisionId,
              tenantId: ctx.tenantId,
              goalId,
              action: t.action,
              targetEntityType: t.action === 'dayparting' ? 'campaign' : 'keyword',
              targetEntityId: `${g.slug}-${t.target}`,
              deltaJson: t.delta,
              predictedImpact: { acosDeltaPct: -8, salesDeltaPct: 12 },
              rationale: t.rationale,
              riskTier: t.risk,
              status: status as any,
              appliedAt: status === 'applied' ? hoursAgo(di * 4) : null,
              createdAt: hoursAgo(di * 6 + 2),
            },
            update: { status: status as any },
          });
          decisionCount++;
        } catch (e: any) {
          console.warn(`  [deep] decision skip ${g.slug}-${di}: ${e.message}`);
        }
      }
    } catch (e: any) {
      console.warn(`  [deep] goal skip ${g.slug}: ${e.message}`);
    }
  }
  console.log(`  [deep] PPC: ${goalCount} goals, ${decisionCount} decisions`);

  // 5. SkuCostProfile + SkuProfitSnapshot + ProfitAnomaly
  let costCount = 0, profitCount = 0, anomalyCount = 0;
  for (const sku of SKU_PROFILES) {
    try {
      const effectiveFrom = daysAgo(60);
      try {
        await prisma.skuCostProfile.upsert({
          where: { tenantId_sku_effectiveFrom: { tenantId: ctx.tenantId, sku: sku.sku, effectiveFrom } },
          create: {
            tenantId: ctx.tenantId,
            sku: sku.sku,
            unitCogsCents: sku.unitCogsCents,
            inboundCostCents: sku.inboundCostCents,
            packagingCostCents: sku.packagingCostCents,
            otherCostCents: sku.otherCostCents,
            effectiveFrom,
          },
          update: { unitCogsCents: sku.unitCogsCents },
        });
        costCount++;
      } catch (e: any) {
        console.warn(`  [deep] sku cost skip ${sku.sku}: ${e.message}`);
      }

      // 14 days of daily profit snapshots
      const totalCogs = sku.unitCogsCents + sku.inboundCostCents + sku.packagingCostCents + sku.otherCostCents;
      for (let d = 0; d < 14; d++) {
        const periodStart = daysAgo(d);
        const periodEnd = daysAgo(d - 1 < 0 ? 0 : d - 1);
        const baseUnits = 30 + ((sku.sku.length + d) % 25);
        const unitsSold = baseUnits + (d % 4 === 0 ? -8 : 0);
        const avgPriceCents = totalCogs * 3 + (d % 5) * 30;
        const revenue = unitsSold * avgPriceCents;
        const cogs = unitsSold * totalCogs;
        const fees = Math.round(revenue * 0.15);
        const adSpend = Math.round(revenue * (0.08 + ((d % 6) * 0.01)));
        const refunds = Math.round(revenue * (d % 7 === 0 ? 0.05 : 0.01));
        const net = revenue - cogs - fees - adSpend - refunds;
        const marginPct = revenue > 0 ? net / revenue : 0;
        const acosPct = revenue > 0 ? adSpend / revenue : 0;
        try {
          await prisma.skuProfitSnapshot.upsert({
            where: { tenantId_sku_period_periodStart: { tenantId: ctx.tenantId, sku: sku.sku, period: 'd', periodStart } },
            create: {
              tenantId: ctx.tenantId,
              sku: sku.sku,
              period: 'd',
              periodStart,
              periodEnd,
              unitsSold,
              revenueCents: revenue,
              cogsCents: cogs,
              amazonFeesCents: fees,
              adSpendCents: adSpend,
              refundsCents: refunds,
              netProfitCents: net,
              marginPct,
              acosPct,
              computedAt: periodEnd,
            },
            update: { netProfitCents: net, marginPct, acosPct },
          });
          profitCount++;
          // anomaly on outlier day
          if (d === 3 && marginPct < 0.2) {
            const snapshot = await prisma.skuProfitSnapshot.findUnique({
              where: { tenantId_sku_period_periodStart: { tenantId: ctx.tenantId, sku: sku.sku, period: 'd', periodStart } },
              select: { id: true },
            });
            if (snapshot) {
              const anomalyId = stableUuid(ctx.tenantId, `anom-${sku.slug}-${d}`);
              try {
                await prisma.profitAnomaly.upsert({
                  where: { id: anomalyId },
                  create: {
                    id: anomalyId,
                    tenantId: ctx.tenantId,
                    sku: sku.sku,
                    snapshotId: snapshot.id,
                    dimension: 'margin',
                    severity: 'med',
                    zScore: -2.4,
                    narrative: `SKU ${sku.sku} 在 ${d} 天前毛利率 ${(marginPct * 100).toFixed(1)}% 显著低于 30 日均值,主要由 refunds 上升 + ad spend 提升驱动。`,
                    status: 'open',
                    detectedAt: periodEnd,
                  },
                  update: { status: 'open' },
                });
                anomalyCount++;
              } catch { /* ignore */ }
            }
          }
        } catch (e: any) {
          console.warn(`  [deep] profit snap skip ${sku.sku}-d${d}: ${e.message}`);
        }
      }
    } catch (e: any) {
      console.warn(`  [deep] sku skip ${sku.sku}: ${e.message}`);
    }
  }
  console.log(`  [deep] Profit: ${costCount} cost profiles, ${profitCount} snapshots, ${anomalyCount} anomalies`);

  // 6. ListingDraft
  let draftCount = 0;
  const drafts = [
    {
      slug: 'draft-cork-yoga',
      asin: 'B0CORKMAT01',
      seedKeywords: ['cork yoga mat', 'eco yoga mat', 'non slip 6mm'],
      productFeatures: ['Natural cork surface', '6mm thick TPE base', 'Lifetime warranty', 'Recyclable'],
      brand: 'Neptune Wellness',
      category: 'Sports & Outdoors / Yoga',
      status: 'draft',
    },
    {
      slug: 'draft-knife-block',
      asin: 'B0DAMA0001',
      seedKeywords: ['damascus chef knife', 'knife block set', 'japanese steel'],
      productFeatures: ['67-layer VG10 steel', '15-piece set', 'Hand-polished handles', 'Lifetime sharpening'],
      brand: 'Neptune Kitchen',
      category: 'Home & Kitchen / Cutlery',
      status: 'ready',
    },
    {
      slug: 'draft-dogbed-ortho',
      asin: 'B0DOGB0001',
      seedKeywords: ['orthopedic dog bed', 'memory foam', 'large dog'],
      productFeatures: ['7-inch memory foam', 'Waterproof inner liner', 'Removable washable cover', '10-year warranty'],
      brand: 'Neptune Pet',
      category: 'Pet Supplies / Dog Beds',
      status: 'draft',
    },
    {
      slug: 'draft-luftreiniger-de',
      asin: 'B0AIRDE001',
      seedKeywords: ['luftreiniger schlafzimmer', 'leiser luftreiniger', '22 db nacht'],
      productFeatures: ['HEPA H13 Filter', '22 dB Nachtmodus', 'Aroma-Diffusor', 'App-Steuerung'],
      brand: 'Neptune Air',
      category: 'Heim & Garten',
      status: 'draft',
    },
    {
      slug: 'draft-water-bottle',
      asin: 'B0WATER001',
      seedKeywords: ['insulated water bottle', '32oz stainless steel', 'leak proof'],
      productFeatures: ['Vacuum insulated 24h cold', 'Powder coat 5-layer', 'BPA-free', '5-year warranty'],
      brand: 'Neptune Hydrate',
      category: 'Sports & Outdoors / Bottles',
      status: 'published',
    },
    {
      slug: 'draft-cooling-mat',
      asin: 'B0DOGB0004',
      seedKeywords: ['cooling dog mat', 'self cooling pet pad', 'summer dog bed'],
      productFeatures: ['Food-grade cooling gel', 'Anti-bite layer', '8h cooling', 'Machine washable'],
      brand: 'Neptune Pet',
      category: 'Pet Supplies / Dog Beds',
      status: 'draft',
    },
  ];
  for (const d of drafts) {
    try {
      const draftId = stableUuid(ctx.tenantId, d.slug);
      await prisma.listingDraft.upsert({
        where: { id: draftId },
        create: {
          id: draftId,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          asin: d.asin,
          marketplace: 'US',
          seedKeywords: d.seedKeywords,
          productFeatures: d.productFeatures,
          brand: d.brand,
          category: d.category,
          status: d.status,
          createdAt: daysAgo(7),
          updatedAt: daysAgo(1),
        },
        update: { status: d.status, productFeatures: d.productFeatures },
      });
      draftCount++;
    } catch (e: any) {
      console.warn(`  [deep] draft skip ${d.slug}: ${e.message}`);
    }
  }
  console.log(`  [deep] Listings: ${draftCount} drafts`);

  // 7. McpServerSession
  let mcpSessCount = 0;
  const mcpSessions = [
    { slug: 'mcp-sess-claude', clientName: 'Claude Desktop', ip: '192.168.1.10', calls: 47, ageH: 2 },
    { slug: 'mcp-sess-cursor', clientName: 'Cursor IDE', ip: '192.168.1.11', calls: 18, ageH: 8 },
    { slug: 'mcp-sess-custom', clientName: 'Custom Python Agent', ip: '10.0.0.42', calls: 132, ageH: 26 },
  ];
  for (const s of mcpSessions) {
    try {
      const id = stableUuid(ctx.tenantId, s.slug);
      const tokenId = stableUuid(ctx.tenantId, `pat-${s.slug}`);
      await prisma.mcpServerSession.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          tokenId,
          clientName: s.clientName,
          ip: s.ip,
          startedAt: hoursAgo(s.ageH),
          endedAt: s.ageH > 12 ? hoursAgo(s.ageH - 6) : null,
          callCount: s.calls,
        },
        update: { callCount: s.calls },
      });
      mcpSessCount++;
    } catch (e: any) {
      console.warn(`  [deep] mcp sess skip ${s.slug}: ${e.message}`);
    }
  }
  console.log(`  [deep] MCP sessions: ${mcpSessCount}`);

  // 8. StatusIncident
  let incCount = 0;
  const incidents = [
    { slug: 'inc-qwen-lag', title: 'Qwen API 短暂延迟 ~ 2x', sev: 'minor' as const, startD: 5, dur: 0.5 },
    { slug: 'inc-webhook-retry', title: 'Webhook 重试时间过长', sev: 'minor' as const, startD: 12, dur: 1.5 },
    { slug: 'inc-image-queue', title: 'Image 任务队列堆积', sev: 'major' as const, startD: 30, dur: 2 },
    { slug: 'inc-postgres-failover', title: 'Postgres 主从切换 (30s 不可用)', sev: 'major' as const, startD: 60, dur: 0.02 },
  ];
  for (const i of incidents) {
    try {
      const id = stableUuid(ctx.tenantId, i.slug);
      await prisma.statusIncident.upsert({
        where: { id },
        create: {
          id,
          title: i.title,
          severity: i.sev,
          description: `事件 ${i.title} —— 影响窗口约 ${i.dur} 小时,自动恢复 + 通知用户。`,
          startedAt: daysAgo(i.startD),
          resolvedAt: daysAgo(i.startD - i.dur / 24),
          postmortemUrl: i.sev === 'major' ? `/status/${i.slug}` : null,
        },
        update: { title: i.title, severity: i.sev },
      });
      incCount++;
    } catch (e: any) {
      console.warn(`  [deep] incident skip ${i.slug}: ${e.message}`);
    }
  }
  console.log(`  [deep] Status incidents: ${incCount}`);

  // 9. A2aSession + A2aMessage
  let a2aSessCount = 0, a2aMsgCount = 0;
  for (let si = 0; si < 3; si++) {
    try {
      const sessId = stableUuid(ctx.tenantId, `a2a-sess-${si}`);
      const externalAgent = ['Claude Squad', 'Cursor Agent', 'Custom Helper'][si];
      await prisma.a2aSession.upsert({
        where: { id: sessId },
        create: {
          id: sessId,
          tenantId: ctx.tenantId,
          externalAgentName: externalAgent,
          status: si === 2 ? 'closed' : 'open',
          startedAt: hoursAgo(si * 8 + 1),
          lastMessageAt: hoursAgo(si * 8),
          closedAt: si === 2 ? hoursAgo(si * 8 - 1) : null,
        },
        update: { status: si === 2 ? 'closed' : 'open' },
      });
      a2aSessCount++;
      for (let mi = 0; mi < A2A_PROMPTS.length; mi++) {
        const p = A2A_PROMPTS[mi];
        const userMsg = stableUuid(ctx.tenantId, `a2a-msg-${si}-${mi}-u`);
        const assistMsg = stableUuid(ctx.tenantId, `a2a-msg-${si}-${mi}-a`);
        await prisma.a2aMessage.upsert({
          where: { id: userMsg },
          create: { id: userMsg, sessionId: sessId, role: 'user', content: p.user, status: 'delivered', createdAt: hoursAgo(si * 8 + 1 - mi * 0.1) },
          update: { content: p.user },
        });
        a2aMsgCount++;
        await prisma.a2aMessage.upsert({
          where: { id: assistMsg },
          create: { id: assistMsg, sessionId: sessId, role: 'assistant', content: p.assistant, status: 'delivered', createdAt: hoursAgo(si * 8 + 1 - mi * 0.1 - 0.05) },
          update: { content: p.assistant },
        });
        a2aMsgCount++;
      }
    } catch (e: any) {
      console.warn(`  [deep] a2a skip ${si}: ${e.message}`);
    }
  }
  console.log(`  [deep] A2A: ${a2aSessCount} sessions, ${a2aMsgCount} messages`);

  console.log(`[deep] DONE`);
}
