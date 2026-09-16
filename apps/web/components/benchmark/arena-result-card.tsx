'use client';

import { useMemo } from 'react';

/**
 * ArenaResultCard — side-by-side variant column.
 *
 * 显示:
 *   - 模型 label + score bar
 *   - latency / cost / tokens 三个 chip
 *   - output 文本（可截断 + "展开"）
 *   - winner 角标（外层组件传 isWinner）
 *   - 错误态：红字 errorMessage
 *
 * 视觉:
 *   cream 卡片底，claude-orange 强调 winner，ink 文字层级。
 */

export type ArenaVariant = {
  id: string;
  model: string;
  modelLabel: string;
  output: string;
  latencyMs: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  errorMessage: string | null;
  finishedAt: string | Date;
  score: number;
};

export interface ArenaResultCardProps {
  variant: ArenaVariant;
  isWinner?: boolean;
  isFastest?: boolean;
  isCheapest?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
  maxScoreInRow?: number;
}

function formatCost(usd: number): string {
  if (usd === 0) return '$0.00';
  if (usd < 0.0001) return `$${usd.toExponential(1)}`;
  if (usd < 1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function ArenaResultCard({
  variant,
  isWinner,
  isFastest,
  isCheapest,
  expanded,
  onToggleExpand,
  maxScoreInRow,
}: ArenaResultCardProps) {
  const outputPreview = useMemo(() => {
    if (expanded) return variant.output;
    return variant.output.length > 500
      ? variant.output.slice(0, 500) + '...'
      : variant.output;
  }, [variant.output, expanded]);

  const scorePct = useMemo(() => {
    const max = Math.max(maxScoreInRow ?? 100, variant.score, 1);
    return Math.max(0, Math.min(100, Math.round((variant.score / max) * 100)));
  }, [variant.score, maxScoreInRow]);

  const hasError = !!variant.errorMessage;

  return (
    <article
      className={[
        'relative flex flex-col rounded-2xl border bg-white transition-all',
        'overflow-hidden',
        isWinner
          ? 'border-claude-orange shadow-lift'
          : 'border-cream-400 hover:border-ink-300',
      ].join(' ')}
    >
      {isWinner ? (
        <div className="absolute right-3 top-3 text-[10px] uppercase tracking-eyebrow font-medium text-claude-orange bg-claude-orange/10 px-2 py-0.5 rounded">
          Winner
        </div>
      ) : null}

      <header className="p-4 border-b border-cream-300">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
              {variant.model}
            </div>
            <h3 className="font-serif text-base text-ink-900 leading-tight truncate">
              {variant.modelLabel}
            </h3>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 text-[10px]">
          <Chip
            label="latency"
            value={formatMs(variant.latencyMs)}
            highlight={isFastest}
            tone="cream"
          />
          <Chip
            label="cost"
            value={formatCost(variant.costUsd)}
            highlight={isCheapest}
            tone="cream"
          />
          <Chip
            label="tokens"
            value={`${variant.tokensIn}→${variant.tokensOut}`}
            tone="cream"
          />
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[10px] text-ink-500 mb-1">
            <span>score</span>
            <span className="font-mono text-ink-700">{variant.score.toFixed(1)}</span>
          </div>
          <div className="h-1.5 bg-cream-300 rounded-full overflow-hidden">
            <div
              className={[
                'h-full transition-all',
                isWinner ? 'bg-claude-orange' : 'bg-ink-700',
              ].join(' ')}
              style={{ width: `${scorePct}%` }}
            />
          </div>
        </div>
      </header>

      <div className="flex-1 p-4 min-h-[180px]">
        {hasError ? (
          <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg p-3">
            <div className="font-medium mb-1">Error</div>
            <div className="font-mono text-[11px] leading-relaxed break-words">
              {variant.errorMessage}
            </div>
          </div>
        ) : (
          <pre className="font-sans text-xs text-ink-700 leading-relaxed whitespace-pre-wrap break-words">
            {outputPreview || <span className="text-ink-400 italic">empty output</span>}
          </pre>
        )}
      </div>

      {variant.output.length > 500 && !hasError ? (
        <footer className="border-t border-cream-300 px-4 py-2">
          <button
            type="button"
            onClick={onToggleExpand}
            className="text-[11px] text-ink-500 hover:text-claude-orange"
          >
            {expanded ? '收起 / Collapse' : `展开 / Expand (${variant.output.length} chars)`}
          </button>
        </footer>
      ) : null}
    </article>
  );
}

function Chip({
  label,
  value,
  highlight,
  tone = 'cream',
}: {
  label: string;
  value: string;
  highlight?: boolean;
  tone?: 'cream' | 'orange';
}) {
  const base = 'inline-flex items-center gap-1 px-2 py-0.5 rounded border';
  const cls =
    highlight
      ? 'bg-claude-orange/10 border-claude-orange/40 text-claude-orange'
      : tone === 'orange'
      ? 'bg-claude-orange/5 border-claude-orange/20 text-claude-orange'
      : 'bg-cream-100 border-cream-400 text-ink-600';
  return (
    <span className={`${base} ${cls}`}>
      <span className="text-ink-400 uppercase tracking-eyebrow">{label}</span>
      <span className="font-mono">{value}</span>
    </span>
  );
}

export default ArenaResultCard;
