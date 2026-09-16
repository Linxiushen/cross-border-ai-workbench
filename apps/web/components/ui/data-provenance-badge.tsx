'use client';

import React from 'react';
import {
  type Provenance,
  type ProvenanceSource,
  PROVENANCE_LABEL,
  PROVENANCE_TOOLTIP,
  confidenceTier,
  formatFreshness,
  isStale,
  isUntrustedProvenance,
  pageBannerCopy,
} from '@/lib/provenance';

/**
 * <DataProvenanceBadge> + <DataProvenanceBanner>
 *
 * Visual rules (all colors via existing tailwind tokens — no new theme):
 *   real         → emerald-50 bg + emerald-700 text + 1.5px green dot pulse
 *   cached_real  → sky-50 bg + sky-700 text
 *   seeded_demo  → cream-200 bg + ink-600 text  (calmer; demo is expected)
 *   synthetic    → claude-50 bg + claude-700 text + warning glyph
 *                  (claude-orange/10 is approximately bg-claude-50 in our palette)
 *   estimated    → ink-100 bg + ink-700 text + leading "~"
 *
 * Tooltip uses native title attribute (no portal dep) plus an aria-describedby
 * mirror for accessibility.
 */

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

const SOURCE_CHIP: Record<ProvenanceSource, string> = {
  real: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cached_real: 'bg-sky-50 text-sky-700 border-sky-200',
  seeded_demo: 'bg-cream-200 text-ink-600 border-cream-400',
  // claude-50 is our brand orange tint — matches the project token convention
  synthetic: 'bg-claude-50 text-claude-700 border-claude-200',
  estimated: 'bg-ink-100 text-ink-700 border-ink-200',
  unknown: 'bg-cream-100 text-ink-500 border-cream-300',
};

const SIZE_STYLE: Record<'sm' | 'md', string> = {
  sm: 'px-1.5 py-0 text-[10px]',
  md: 'px-2 py-0.5 text-[11px]',
};

export interface DataProvenanceBadgeProps {
  /** Pre-extracted provenance block (e.g. via lib/provenance.ts#extractProvenance). */
  provenance?: Provenance | null;
  /** Inline override — convenient when you already have just the source string. */
  source?: ProvenanceSource;
  freshness?: string | null;
  confidence?: number | null;
  note?: string | null;
  /** Compact (sm) for table headers and dense rows; md is the default. */
  size?: 'sm' | 'md';
  /** Hide if `source==='real'` and stale check passes — UI noise reduction. */
  hideWhenReal?: boolean;
  className?: string;
}

/**
 * Single inline chip — drop next to a number, ASIN, score, etc.
 *
 *   <DataProvenanceBadge provenance={p} />
 *   <DataProvenanceBadge source="estimated" note="LLM 推断" />
 */
export function DataProvenanceBadge(props: DataProvenanceBadgeProps) {
  const merged: Provenance | undefined = props.provenance
    ? props.provenance
    : props.source
    ? {
        source: props.source,
        freshness: props.freshness ?? null,
        confidence: props.confidence ?? null,
        note: props.note ?? null,
      }
    : undefined;

  if (!merged) return null;
  if (props.hideWhenReal && merged.source === 'real' && !isStale(merged.freshness)) {
    return null;
  }

  const size = props.size ?? 'md';
  const label = PROVENANCE_LABEL[merged.source];
  const tip = buildTooltip(merged);
  const tier = confidenceTier(merged.confidence);

  return (
    <span
      title={tip}
      role="status"
      aria-label={tip}
      className={cx(
        'inline-flex items-center gap-1 rounded-full border font-medium align-middle whitespace-nowrap',
        SOURCE_CHIP[merged.source],
        SIZE_STYLE[size],
        props.className,
      )}
    >
      <Glyph source={merged.source} />
      <span>{label}</span>
      {tier && (
        <span
          className={cx(
            'ml-0.5 inline-block w-1 h-1 rounded-full',
            tier === 'high'
              ? 'bg-emerald-500'
              : tier === 'med'
              ? 'bg-amber-500'
              : 'bg-rose-500',
          )}
          aria-hidden
        />
      )}
    </span>
  );
}

function buildTooltip(p: Provenance): string {
  const base = PROVENANCE_TOOLTIP[p.source];
  const parts: string[] = [base];
  if (p.freshness) {
    parts.push(`更新于 ${formatFreshness(p.freshness)}`);
    if (isStale(p.freshness)) parts.push('（数据较旧，建议刷新）');
  }
  if (p.confidence != null && Number.isFinite(p.confidence)) {
    parts.push(`置信度 ${(p.confidence * 100).toFixed(0)}%`);
  }
  if (p.note) parts.push(`备注：${p.note}`);
  return parts.join(' · ');
}

function Glyph({ source }: { source: ProvenanceSource }) {
  if (source === 'real') {
    return (
      <span className="relative inline-flex w-1.5 h-1.5" aria-hidden>
        <span className="absolute inline-flex w-full h-full rounded-full bg-emerald-400 opacity-75 animate-ping" />
        <span className="relative inline-flex w-1.5 h-1.5 rounded-full bg-emerald-500" />
      </span>
    );
  }
  if (source === 'cached_real') {
    return <span aria-hidden className="text-[9px]">◐</span>;
  }
  if (source === 'synthetic') {
    return <span aria-hidden className="text-[9px]">⚠</span>;
  }
  if (source === 'estimated') {
    return <span aria-hidden className="font-mono text-[10px]">~</span>;
  }
  if (source === 'seeded_demo') {
    return <span aria-hidden className="text-[9px]">◇</span>;
  }
  return <span aria-hidden className="text-[9px]">·</span>;
}

/* ────────────────────────── page banner ────────────────────────── */

export interface DataProvenanceBannerProps {
  /**
   * Provenance for the whole page. If the source is `real` / `cached_real` /
   * `estimated` / `unknown` the banner self-hides — only `seeded_demo` and
   * `synthetic` get a sticky callout.
   */
  provenance?: Provenance | null;
  /** Override behavior — force render even for real provenance. */
  forceShow?: boolean;
  className?: string;
  /** Optional CTA, e.g. <a href="/settings/integrations">绑定 Amazon</a>. */
  action?: React.ReactNode;
}

/**
 * Sticky page-top banner.
 *
 *   <DataProvenanceBanner provenance={provenance} action={<a ...>立即绑定 →</a>} />
 *
 * Self-hides when the page data is real — zero footprint in happy path.
 */
export function DataProvenanceBanner(props: DataProvenanceBannerProps) {
  const p = props.provenance;
  if (!p) return null;
  const copy = pageBannerCopy(p);
  if (!copy && !props.forceShow) return null;

  // synthetic ⇒ stronger warning (claude-orange tinted)
  // seeded_demo ⇒ calm info (cream)
  // forceShow on other sources ⇒ neutral ink tone (informational only)
  const tone = copy?.tone ?? (p.source === 'estimated' ? 'info' : 'info');
  const palette =
    tone === 'warn'
      ? 'bg-claude-50 border-claude-200 text-claude-800'
      : p.source === 'estimated'
      ? 'bg-ink-100 border-ink-200 text-ink-700'
      : 'bg-cream-100 border-cream-300 text-ink-700';

  const title = copy?.title
    ?? (p.source === 'estimated'
      ? '数据为估算 · 仅供参考'
      : p.source === 'real'
      ? '实时数据'
      : p.source === 'cached_real'
      ? '缓存数据'
      : '数据来源说明');

  const body = copy?.body
    ?? (p.note ?? PROVENANCE_TOOLTIP[p.source]);

  return (
    <div
      role="alert"
      className={cx(
        'flex items-start gap-3 px-4 py-3 mb-4 rounded-xl border text-sm',
        palette,
        props.className,
      )}
    >
      <DataProvenanceBadge provenance={p} size="md" className="mt-0.5 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="font-medium">{title}</div>
        <div className="mt-1 text-[12px] leading-relaxed opacity-90">{body}</div>
      </div>
      {props.action && <div className="shrink-0 self-center">{props.action}</div>}
    </div>
  );
}

/* ────────────────────────── group rollup ────────────────────────── */

/**
 * When a page mixes multiple tool outputs, this picks the "weakest" provenance
 * to drive the page-level banner — synthetic ≻ seeded_demo ≻ estimated ≻ cached_real ≻ real.
 * (Worst trust wins the banner so we never under-warn.)
 */
export function reducePageProvenance(items: Array<Provenance | null | undefined>): Provenance | null {
  const order: ProvenanceSource[] = [
    'synthetic',
    'seeded_demo',
    'estimated',
    'cached_real',
    'real',
    'unknown',
  ];
  let worst: Provenance | null = null;
  for (const p of items) {
    if (!p) continue;
    if (!worst) {
      worst = p;
      continue;
    }
    if (order.indexOf(p.source) < order.indexOf(worst.source)) {
      worst = p;
    }
  }
  return worst;
}

/** Convenience boolean for callers — "should I show *any* warning UI?" */
export function shouldWarnUI(p?: Provenance | null): boolean {
  return !!p && isUntrustedProvenance(p.source);
}
