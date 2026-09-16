'use client';

import React, { useState } from 'react';
import {
  type Provenance,
  PROVENANCE_LABEL,
  PROVENANCE_TOOLTIP,
  confidenceTier,
  formatFreshness,
  isStale,
} from '@/lib/provenance';

/**
 * <DataProvenanceTooltip>
 *
 * A richer popover that wraps any child node and reveals provenance details
 * on hover/focus. Useful when the native `title` attr on <DataProvenanceBadge>
 * is too cramped (e.g. inside dense tables or chart legends).
 *
 * Implementation:
 *   - Pure CSS positioning, no portal dependency.
 *   - Hover, focus, and tap (mobile) all reveal the popover.
 *   - Self-closing on Escape for accessibility.
 *
 * Token palette: cream / ink / claude-orange (no new theme entries).
 */

export interface DataProvenanceTooltipProps {
  provenance?: Provenance | null;
  /** Trigger element — defaults to a small "ⓘ" affordance. */
  children?: React.ReactNode;
  /** Where the popover anchors. */
  side?: 'top' | 'bottom' | 'right' | 'left';
  className?: string;
}

export function DataProvenanceTooltip({
  provenance,
  children,
  side = 'top',
  className,
}: DataProvenanceTooltipProps) {
  const [open, setOpen] = useState(false);

  if (!provenance) {
    // still render the child — graceful no-op
    return <>{children}</>;
  }

  const handleEsc = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') setOpen(false);
  };

  const sideClasses =
    side === 'top'
      ? 'bottom-full left-1/2 -translate-x-1/2 mb-2'
      : side === 'bottom'
      ? 'top-full left-1/2 -translate-x-1/2 mt-2'
      : side === 'left'
      ? 'right-full top-1/2 -translate-y-1/2 mr-2'
      : 'left-full top-1/2 -translate-y-1/2 ml-2';

  const tier = confidenceTier(provenance.confidence);
  const tierLabel =
    tier === 'high' ? '高置信' : tier === 'med' ? '中置信' : tier === 'low' ? '低置信' : null;
  const stale = isStale(provenance.freshness);

  return (
    <span
      className={['relative inline-flex items-center', className].filter(Boolean).join(' ')}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={handleEsc}
    >
      {children ?? (
        <button
          type="button"
          aria-label="数据来源"
          className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-cream-100 border border-cream-400 text-ink-500 hover:bg-claude-50 hover:text-claude-700 hover:border-claude-200 text-[9px] font-medium transition-colors"
          onClick={() => setOpen((v) => !v)}
        >
          ⓘ
        </button>
      )}
      {open && (
        <div
          role="tooltip"
          className={[
            'absolute z-40 w-64 px-3 py-2.5 rounded-xl bg-white border border-cream-300 shadow-lift',
            'text-[11px] text-ink-700 leading-relaxed text-left',
            'animate-fade-up',
            sideClasses,
          ].join(' ')}
        >
          <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
            数据来源 · {PROVENANCE_LABEL[provenance.source]}
          </div>
          <div className="text-ink-700">{PROVENANCE_TOOLTIP[provenance.source]}</div>
          {(provenance.freshness || provenance.note || tierLabel) && (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[10.5px] text-ink-600">
              {provenance.freshness && (
                <>
                  <dt className="text-ink-400">更新于</dt>
                  <dd className={stale ? 'text-amber-700 font-medium' : ''}>
                    {formatFreshness(provenance.freshness)}
                    {stale && ' · 已过期'}
                  </dd>
                </>
              )}
              {tierLabel && (
                <>
                  <dt className="text-ink-400">置信度</dt>
                  <dd>
                    {tierLabel}
                    {provenance.confidence != null && Number.isFinite(provenance.confidence) &&
                      ` (${(provenance.confidence * 100).toFixed(0)}%)`}
                  </dd>
                </>
              )}
              {provenance.note && (
                <>
                  <dt className="text-ink-400">备注</dt>
                  <dd>{provenance.note}</dd>
                </>
              )}
            </dl>
          )}
        </div>
      )}
    </span>
  );
}
