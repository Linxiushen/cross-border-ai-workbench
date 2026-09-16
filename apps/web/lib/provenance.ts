/**
 * Data Provenance — shared TypeScript types + helpers for the front-end.
 *
 * Background:
 *   The agent backend (Stream B) wraps every MCPToolResult in an envelope
 *     { ok, data, provenance: { source, freshness?, confidence?, note? }, error? }
 *   The UI needs to read `provenance.source` and render a badge so users can
 *   distinguish:
 *     - real Amazon SP-API data       (source='real')
 *     - cached / stale real data      (source='cached_real')
 *     - seeded demo data (intentional, kept for demos per project memory)
 *                                     (source='seeded_demo')
 *     - synthesized placeholder data  (source='synthetic') — Math.random output
 *     - LLM-estimated / inferred      (source='estimated')
 *
 *   This file is pure, no React imports — safe to import from server + client.
 *
 *   Tokens used downstream by <DataProvenanceBadge>:
 *     real         → emerald-50 bg + emerald-700 text + pulse dot
 *     cached_real  → sky-50 bg + sky-700 text
 *     seeded_demo  → cream-200 bg + ink-600 text + tooltip
 *     synthetic    → claude-50 bg + claude-700 text + warning glyph
 *     estimated    → ink-100 bg + ink-700 text + ~ prefix
 *     unknown      → cream-100 bg + ink-500 text  (silent fallback)
 */

export type ProvenanceSource =
  | 'real'
  | 'cached_real'
  | 'seeded_demo'
  | 'synthetic'
  | 'estimated'
  | 'unknown';

export interface Provenance {
  /** Where the data physically came from. */
  source: ProvenanceSource;
  /**
   * When the underlying data was fetched / computed. ISO8601 string.
   * REQUIRED conceptually for source='real' and source='cached_real';
   * tolerated absent so older API responses don't crash the UI.
   */
  freshness?: string | null;
  /**
   * 0..1 self-reported confidence. Mostly meaningful for source='estimated'
   * but also surfaced for clustered/scored outputs.
   */
  confidence?: number | null;
  /**
   * Short human reason / context. Required for synthetic / estimated /
   * seeded_demo per the prompt contract (Stream B fills these in).
   */
  note?: string | null;
}

/**
 * Shape of any payload the backend may have wrapped in the new envelope.
 * Older endpoints returning raw data without provenance are handled by
 * `extractProvenance(payload)` falling back to undefined.
 */
export interface ProvenanceEnvelope<T = unknown> {
  ok?: boolean;
  data?: T;
  provenance?: Provenance;
  error?: { code?: string; message?: string } | null;
}

/* ─────────────────────── label / copy tables ─────────────────────── */

/**
 * Short Chinese label shown inside the badge chip.
 * Kept compact so they survive in dense table headers.
 */
export const PROVENANCE_LABEL: Record<ProvenanceSource, string> = {
  real: '实时',
  cached_real: '缓存',
  seeded_demo: '演示',
  synthetic: '合成',
  estimated: '估算',
  unknown: '未知',
};

/** Longer Chinese explanation surfaced in the tooltip. */
export const PROVENANCE_TOOLTIP: Record<ProvenanceSource, string> = {
  real: '来自真实数据源（如 Amazon SP-API），可作为决策依据',
  cached_real: '真实数据的缓存版本，可能略有延迟，仍可作为参考',
  seeded_demo: '演示数据 · 仅用于产品体验。绑定真实店铺后会替换为实时数据',
  synthetic: '⚠ 合成的占位数据，由算法生成，不反映真实市场，请勿据此决策',
  estimated: '由模型或启发式推断得出的估算值，请理性参考',
  unknown: '数据来源未声明',
};

/** Whether this provenance kind is risky enough to warrant a page-level banner. */
export function isUntrustedProvenance(source: ProvenanceSource): boolean {
  return source === 'synthetic' || source === 'seeded_demo';
}

/* ─────────────────────── helpers ─────────────────────── */

/**
 * Try to read a provenance block from an arbitrary API response.
 * - If the payload IS the envelope shape (has .provenance), return that.
 * - If a wrapper key is present (data / result / payload), recurse one level.
 * - Otherwise undefined → UI hides the badge silently (back-compat).
 */
export function extractProvenance(input: unknown): Provenance | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const obj = input as Record<string, unknown>;
  const direct = obj.provenance;
  if (direct && typeof direct === 'object') {
    const p = direct as Partial<Provenance>;
    if (typeof p.source === 'string') return normalizeProvenance(p);
  }
  // common one-level nesting
  for (const k of ['data', 'result', 'payload', 'body']) {
    const v = obj[k];
    if (v && typeof v === 'object') {
      const nested = (v as Record<string, unknown>).provenance;
      if (nested && typeof nested === 'object') {
        const p = nested as Partial<Provenance>;
        if (typeof p.source === 'string') return normalizeProvenance(p);
      }
    }
  }
  return undefined;
}

/** Defensive normalizer — coerce unexpected source strings to 'unknown'. */
export function normalizeProvenance(p: Partial<Provenance>): Provenance {
  const validSources: ProvenanceSource[] = [
    'real',
    'cached_real',
    'seeded_demo',
    'synthetic',
    'estimated',
    'unknown',
  ];
  const source = validSources.includes(p.source as ProvenanceSource)
    ? (p.source as ProvenanceSource)
    : 'unknown';
  return {
    source,
    freshness: p.freshness ?? null,
    confidence: typeof p.confidence === 'number' ? p.confidence : null,
    note: p.note ?? null,
  };
}

/**
 * Format an ISO8601 freshness string into a relative-time Chinese label.
 * - <60s   → "刚刚"
 * - <60min → "{N} 分钟前"
 * - <24h   → "{N} 小时前"
 * - <30d   → "{N} 天前"
 * - older  → formatted date
 */
export function formatFreshness(iso?: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const diffMs = Date.now() - t;
  if (diffMs < 0) return new Date(t).toLocaleString('zh-CN');
  const s = Math.floor(diffMs / 1000);
  if (s < 60) return '刚刚';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(t).toLocaleDateString('zh-CN');
}

/**
 * True when freshness is older than `staleAfterDays` (default 7).
 * UI uses this to add an "数据较旧，建议刷新" hint next to real/cached_real
 * badges (per prompt directive #7).
 */
export function isStale(iso?: string | null, staleAfterDays = 7): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  const ageMs = Date.now() - t;
  return ageMs > staleAfterDays * 24 * 3600 * 1000;
}

/** Confidence → coarse tier consumed by the badge UI. */
export function confidenceTier(value?: number | null): 'high' | 'med' | 'low' | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (value >= 0.75) return 'high';
  if (value >= 0.45) return 'med';
  return 'low';
}

/**
 * Sticky-banner copy for whole-page warnings (seeded_demo / synthetic).
 * Returned `null` ⇒ no banner needed.
 */
export function pageBannerCopy(p?: Provenance | null):
  | { tone: 'warn' | 'info'; title: string; body: string }
  | null {
  if (!p) return null;
  if (p.source === 'synthetic') {
    return {
      tone: 'warn',
      title: '⚠ 当前页面包含合成的示例数据',
      body:
        '这些数字由算法占位生成，不反映真实市场。请勿据此做出经营决策。' +
        (p.note ? ` 原因：${p.note}` : ' 请在「设置 · 集成」中绑定 Amazon SP-API 以获取真实数据。'),
    };
  }
  if (p.source === 'seeded_demo') {
    return {
      tone: 'info',
      title: '演示模式 · 以下为示例数据',
      body:
        '您尚未绑定真实 Amazon 店铺账号，当前展示的是演示种子数据。' +
        (p.note ? `（${p.note}）` : '在「设置 · 集成」中完成 SP-API 绑定后会自动切换为实时数据。'),
    };
  }
  return null;
}
