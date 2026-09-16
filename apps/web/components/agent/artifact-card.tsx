'use client';

import React from 'react';
import { DataProvenanceBadge } from '@/components/ui/data-provenance-badge';
import { DataProvenanceTooltip } from '@/components/ui/data-provenance-tooltip';
import { type Provenance, extractProvenance } from '@/lib/provenance';

/**
 * <ArtifactCard>
 *
 * Reusable wrapper for any artifact rendered inside the agent chat (image,
 * listing draft, product candidates, sub-agent results, etc.). It draws the
 * standard cream card frame and — critically — surfaces a provenance badge
 * in the top-right corner whenever the upstream tool result carries one.
 *
 * Why a wrapper:
 *   The existing components/agent/agent-chat.tsx renders artifacts inline.
 *   This wrapper lets us standardize provenance presentation across:
 *     - chat artifacts
 *     - report-exporter previews
 *     - any future studio surfaces
 *   without scattering badge logic into each artifact body.
 *
 * Token palette: cream / ink / claude-orange (no new theme).
 */

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export interface ArtifactCardProps {
  /** Short kind label shown as the eyebrow (e.g. "选品候选 · product_research"). */
  title?: React.ReactNode;
  /**
   * Provenance to render in the top-right. Pass `null` to hide explicitly.
   * If undefined and `rawPayload` is provided, we attempt to extract it.
   */
  provenance?: Provenance | null;
  /**
   * Optional raw payload — used to auto-extract `.provenance` when callers
   * don't bother to lift it out. Older agent_event tool_results without an
   * envelope will simply yield no badge (graceful degradation).
   */
  rawPayload?: unknown;
  /**
   * Tool name from the runtime — surfaced as a small mono chip alongside the
   * eyebrow. Helps the user trace which tool emitted the card.
   */
  toolName?: string;
  /** Tone applies to the left accent stripe and the eyebrow color. */
  tone?: 'neutral' | 'orange' | 'success' | 'warn';
  children: React.ReactNode;
  className?: string;
}

const TONE_BORDER: Record<NonNullable<ArtifactCardProps['tone']>, string> = {
  neutral: 'border-cream-300',
  orange: 'border-claude-200',
  success: 'border-emerald-200',
  warn: 'border-amber-200',
};

const TONE_EYEBROW: Record<NonNullable<ArtifactCardProps['tone']>, string> = {
  neutral: 'text-ink-500',
  orange: 'text-claude-orange',
  success: 'text-emerald-700',
  warn: 'text-amber-700',
};

export function ArtifactCard(props: ArtifactCardProps) {
  const tone = props.tone ?? 'neutral';
  const provenance: Provenance | null | undefined =
    props.provenance !== undefined
      ? props.provenance
      : extractProvenance(props.rawPayload) ?? null;

  return (
    <div
      className={cx(
        'mt-2 bg-white rounded-xl border shadow-soft',
        TONE_BORDER[tone],
        props.className,
      )}
    >
      {(props.title || provenance || props.toolName) && (
        <div className="flex items-center gap-2 px-4 pt-3 pb-2 border-b border-cream-200">
          <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
            {props.title && (
              <div
                className={cx(
                  'text-[10px] uppercase tracking-eyebrow font-medium',
                  TONE_EYEBROW[tone],
                )}
              >
                {props.title}
              </div>
            )}
            {props.toolName && (
              <code className="text-[10px] px-1.5 py-0 rounded bg-cream-100 text-ink-500 font-mono">
                {props.toolName}
              </code>
            )}
          </div>
          {provenance && (
            <DataProvenanceTooltip provenance={provenance} side="bottom">
              <DataProvenanceBadge provenance={provenance} size="sm" />
            </DataProvenanceTooltip>
          )}
        </div>
      )}
      <div className="px-4 py-3">{props.children}</div>
    </div>
  );
}
