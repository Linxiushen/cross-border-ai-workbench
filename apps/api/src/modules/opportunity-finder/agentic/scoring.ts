/**
 * Pure deterministic helpers for the opportunity-finder agentic pipeline.
 *
 * Everything here is side-effect free + seedable from a string hash so that:
 *   - The same seedQuery + marketplace always produces the same candidate ASIN list,
 *     which lets the demo screenshots stay stable across page reloads.
 *   - Unit tests can pin a hash and assert exact outputs.
 *   - Scoring math is unit-testable in isolation from Prisma / LLM.
 *
 * NONE of the functions in this file hit the network, the DB, or Anthropic.
 */

// ─────────────────────────────────────────────────────────────
//  Data provenance
// ─────────────────────────────────────────────────────────────

/**
 * The ASIN harvester (harvestAsinsFromSeed) is a deterministic SYNTHETIC generator —
 * it never hits a real catalog. Until a real provider (Keepa / Helium10 / SP-API) is
 * wired AND its key is present, every downstream score / brief / forecast is computed
 * over synthesized inputs and MUST be labelled as such so it is never read as real
 * market data. Flip automatically once a provider key is configured.
 */
export function isSyntheticHarvest(): boolean {
  return !(
    process.env.KEEPA_API_KEY ||
    process.env.HELIUM10_API_KEY ||
    process.env.AMAZON_SP_API_REFRESH_TOKEN
  );
}

/** Short tag prepended to a niche's rationale when harvest is synthetic. */
export const SYNTHETIC_TAG = '［合成数据·仅供方法演示］';

/** Full caveat stored in provenance / niche reasoning when harvest is synthetic. */
export const SYNTHETIC_DATA_NOTE =
  '本次候选竞品为合成占位数据(未接入 Keepa / Helium10 / SP-API),以下评分、预测与结论仅用于方法演示,不代表真实市场。绑定真实数据源后结果才可作为选品依据。';

/** English variant injected into LLM system prompts so generated prose hedges. */
export const SYNTHETIC_DATA_NOTE_EN =
  'IMPORTANT: the competitor inputs below are SYNTHESIZED placeholders (no real catalog data is wired). ' +
  'Do NOT present any figure as a real measurement; frame the analysis as illustrative/methodological and hedge accordingly.';

// ─────────────────────────────────────────────────────────────
//  Deterministic hashing & PRNG
// ─────────────────────────────────────────────────────────────

/** FNV-1a 32-bit hash — small, fast, no deps, good enough for seeding mulberry32. */
export function fnv1a32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    // 32-bit FNV prime multiply
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 PRNG — 1-call seeded generator. Returns a closure (next ∈ [0,1)). */
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return function next(): number {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─────────────────────────────────────────────────────────────
//  Common numeric helpers
// ─────────────────────────────────────────────────────────────

export function clamp01(n: number): number {
  if (typeof n !== 'number' || Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

export function clamp(n: number, min: number, max: number): number {
  if (typeof n !== 'number' || Number.isNaN(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

export function variance(xs: number[]): number {
  if (xs.length === 0) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return xs.reduce((acc, x) => acc + (x - mean) * (x - mean), 0) / xs.length;
}

// ─────────────────────────────────────────────────────────────
//  Synthetic ASIN generation
// ─────────────────────────────────────────────────────────────

export interface SyntheticAsin {
  asin: string;
  title: string;
  brand: string;
  bsr: number;
  priceCents: number;
  reviewCount: number;
  rating: number;
  estimatedRevenueCents: number;
  /** Cluster seed — niche-clustering stage uses this when LLM unavailable. */
  clusterHint: number;
}

const SUFFIXES = ['Pro', 'Mini', 'Max', 'Air', 'Plus', 'Studio', 'Sport', 'Classic', 'Eco', 'Smart'];
const MODIFIERS = [
  'for travel',
  'for kids',
  'for gym',
  'wireless',
  'rechargeable',
  'waterproof',
  'premium',
  'compact',
  'heavy-duty',
];
const BRANDS = ['Aurora', 'Helix', 'Nimbus', 'Vertex', 'Lumen', 'Forge', 'Pace', 'Pivot', 'Echo'];

/**
 * Derive 12-20 candidate ASINs from a seed string in a fully deterministic way.
 *
 * Why deterministic: demo data must be stable; the scoring stage's "did the LLM
 * agree with our prior?" check needs reproducibility; and snapshot tests can
 * pin exact ASIN counts/titles.
 *
 * TODO(real-impl): swap this for `Helium10Service.searchByKeyword()` /
 * `JungleScoutService.productDatabase()`; signature should remain the same
 * Promise<SyntheticAsin[]> so the pipeline doesn't care which provider answered.
 */
export function harvestAsinsFromSeed(
  seed: string,
  marketplace: string,
  filters?: {
    maxAsins?: number;
    maxReviews?: number;
    minRating?: number;
    priceMinCents?: number;
    priceMaxCents?: number;
    minRevenueCents?: number;
  },
): SyntheticAsin[] {
  const baseSeed = fnv1a32(`${seed}::${marketplace}`);
  const rand = mulberry32(baseSeed);
  // Vary count 12-20 deterministically.
  const targetCount = 12 + Math.floor(rand() * 9);
  const cap = Math.min(filters?.maxAsins ?? 60, targetCount);

  const out: SyntheticAsin[] = [];
  // Permit up to 3× attempts so filters don't permanently starve the result set
  for (let i = 0; out.length < cap && i < cap * 3; i++) {
    const reviewCount = Math.floor(20 + rand() * 4000);
    const priceCents = Math.floor(900 + rand() * 9000);
    const rating = +(3.0 + rand() * 2).toFixed(1);
    const bsr = Math.floor(800 + rand() * 60_000);
    const monthlyUnits = Math.floor(200 + rand() * 6_000);
    const revenue = priceCents * monthlyUnits;

    if (filters?.maxReviews != null && reviewCount > filters.maxReviews) continue;
    if (filters?.minRating != null && rating < filters.minRating) continue;
    if (filters?.priceMinCents != null && priceCents < filters.priceMinCents) continue;
    if (filters?.priceMaxCents != null && priceCents > filters.priceMaxCents) continue;
    if (filters?.minRevenueCents != null && revenue < filters.minRevenueCents) continue;

    const suffix = SUFFIXES[Math.floor(rand() * SUFFIXES.length)];
    const modifier = MODIFIERS[Math.floor(rand() * MODIFIERS.length)];
    const brand = BRANDS[Math.floor(rand() * BRANDS.length)];
    // ASIN: B0 + 8 chars from rand stream — guaranteed unique-enough within a scan
    const tail = Math.floor(rand() * 0xfffffff)
      .toString(36)
      .toUpperCase()
      .padStart(8, '0')
      .slice(0, 8);

    out.push({
      asin: `B0${tail}`,
      title: `${brand} ${seed} ${suffix} ${modifier}`,
      brand,
      bsr,
      priceCents,
      reviewCount,
      rating,
      estimatedRevenueCents: revenue,
      // 3-5 niche buckets — we hash brand+suffix to keep it correlated with title tokens
      clusterHint: fnv1a32(`${brand}:${suffix}`) % 5,
    });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
//  Six-axis scoring formulas
// ─────────────────────────────────────────────────────────────

export interface SixAxisScores {
  demand: number;
  competition: number;
  margin: number;
  trend: number;
  seasonality: number;
  barrier: number;
}

/**
 * Overall niche score — weighted blend across the six axes.
 *
 * Higher = better. Note the inversions for axes where "lower is more attractive":
 *   - competition: lower → more open market → higher value to us, so we use (1 - competition)
 *   - seasonality: read as "seasonality RISK" by callers (higher = more concentrated demand
 *     in narrow window), so (1 - seasonalityRisk)
 *   - barrier:    higher BARRIER = harder to enter, so we use (1 - barrier)
 *
 * Weights chosen to mirror the rule-of-thumb most senior selection analysts use:
 *   demand carries the most weight because nothing else matters if no one buys;
 *   competition + margin tie for second; trend / seasonality / barrier are
 *   smaller modifiers.
 */
export function scoreOverall(scores: SixAxisScores): number {
  const demand = clamp01(scores.demand);
  const competition = clamp01(scores.competition);
  const margin = clamp01(scores.margin);
  const trend = clamp01(scores.trend);
  const seasonality = clamp01(scores.seasonality);
  const barrier = clamp01(scores.barrier);

  const blended =
    demand * 0.25 +
    (1 - competition) * 0.20 +
    margin * 0.20 +
    trend * 0.15 +
    (1 - seasonality) * 0.10 +
    (1 - barrier) * 0.10;

  return clamp01(blended);
}

/**
 * Confidence score for a niche estimate.
 *
 * Two ingredients:
 *   1. Sample-size bonus — more candidate ASINs → more reliable.
 *      sqrt curve so going from 5 → 10 ASINs adds more confidence than 50 → 55.
 *   2. Variance penalty — if the six axes disagree wildly (e.g. demand=0.9 but
 *      margin=0.1 and competition=0.95), we're less sure the niche is coherent.
 *
 * Returns a value in [0,1] where >=0.7 is "high confidence", 0.4-0.7 medium, <0.4 low.
 */
export function confidenceFromSample(asinCount: number, scores: SixAxisScores): number {
  const sample = Math.max(0, asinCount);
  const sampleBonus = 0.4 * Math.sqrt(Math.min(sample, 40) / 10); // saturates around n=40
  const variancePenalty = 0.3 * variance(Object.values(scores));
  return clamp01(0.4 + sampleBonus - variancePenalty);
}

/**
 * Project 7-day / 30-day demand based on current scores.
 *
 * Heuristic: the demand axis is normalised against category P50, so multiplying by
 * a plausible monthly-revenue ceiling (here taken as the median competitor revenue
 * if known, else $50k) approximates expected revenue capture in that horizon.
 *
 * In a real deployment we'd plug Keepa trend curves in here; for the demo a
 * smooth heuristic is enough that the chart "looks right" + reacts to score changes.
 */
export function forecastDemand(
  scores: SixAxisScores,
  asinCount: number,
  medianRevenueCents = 5_000_000,
): { sevenDayUnits: number; thirtyDayRevenueCents: number; ninetyDayRevenueCents: number } {
  const drive = clamp01(scores.demand * 0.6 + scores.trend * 0.4);
  const scaleByMarketSize = Math.min(1, asinCount / 20);
  const monthlyUnitProxy = Math.round(medianRevenueCents / 5000); // priceCents≈5000 average
  const sevenDayUnits = Math.round(drive * monthlyUnitProxy * 0.25 * scaleByMarketSize);
  const thirtyDayRevenueCents = Math.round(drive * medianRevenueCents * scaleByMarketSize);
  const ninetyDayRevenueCents = Math.round(thirtyDayRevenueCents * 2.7); // sub-linear growth
  return { sevenDayUnits, thirtyDayRevenueCents, ninetyDayRevenueCents };
}

// ─────────────────────────────────────────────────────────────
//  Cluster seeding (fallback when LLM unavailable)
// ─────────────────────────────────────────────────────────────

/**
 * Bucket ASINs into 3-5 clusters using brand/suffix hash hints baked into the
 * synthetic data. Falls back to first-title-token if hints are missing
 * (when real SP-API data is plugged in).
 */
export function seedClusters<T extends { title?: string | null; clusterHint?: number }>(
  asins: T[],
): Array<{ label: string; members: T[] }> {
  const buckets = new Map<string, T[]>();
  for (const a of asins) {
    const key =
      a.clusterHint != null
        ? `cluster-${a.clusterHint}`
        : ((a.title ?? '').split(/\s+/)[0]?.toLowerCase() || 'misc');
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(a);
  }
  const out: Array<{ label: string; members: T[] }> = [];
  let i = 0;
  for (const [key, members] of buckets.entries()) {
    if (members.length === 0) continue;
    out.push({ label: humanizeClusterLabel(key, i, members), members });
    i++;
  }
  // 3-5 clusters: merge tail buckets into smallest if there are too many,
  // split the largest if too few. Keeping the cap soft — pipeline tolerates 2 or 6.
  if (out.length > 5) {
    out.sort((a, b) => b.members.length - a.members.length);
    const head = out.slice(0, 4);
    const tail = out.slice(4);
    const merged = tail.flatMap((c) => c.members);
    head.push({ label: 'Misc / long-tail', members: merged });
    return head;
  }
  return out;
}

function humanizeClusterLabel<T extends { title?: string | null }>(
  rawKey: string,
  index: number,
  members: T[],
): string {
  // If the bucket key is a synthetic cluster-N, pull the most common second token from titles
  if (rawKey.startsWith('cluster-')) {
    const tokens = members
      .map((m) => (m.title ?? '').split(/\s+/)[1])
      .filter((t): t is string => !!t);
    if (tokens.length > 0) {
      const counts = new Map<string, number>();
      for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top) return `${capitalize(top)} cluster #${index + 1}`;
    }
    return `Cluster #${index + 1}`;
  }
  return capitalize(rawKey);
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1);
}
