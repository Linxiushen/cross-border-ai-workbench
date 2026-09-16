'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ScoreRadar } from './score-radar';

/**
 * NicheCard — 复用卡片，供 overview / scan-detail / watchlist 三处使用。
 *
 * 设计：
 *  - 主体：niche 名 + score 徽章 + 内嵌 mini radar + 简短 brief 摘要
 *  - hover: 浮出 "详情" / "watch" 操作 (回调由外部传入)
 *  - 视觉风格与 settings/integrations 对齐 (cream/ink/claude-orange)
 *
 * 数据契约：score 字段统一接受 0..1 浮点（后端 OpportunityNiche 的存储格式）。
 * 内部展示会 *100 取整成 0..100 的整数。
 */

export type NicheCardScores = {
  overall: number; // 0..1
  demand: number;
  competition: number;
  seasonality: number;
  barrier: number;
};

export type NicheCardData = {
  id: string;
  label: string;
  scores: NicheCardScores;
  rationale?: string | null;
  asinCount?: number;
  /** 可选：上次同名 niche 的 overall（用于 delta，watchlist 用） */
  previousOverall?: number | null;
};

export interface NicheCardProps {
  niche: NicheCardData;
  /** 详情按钮：href 优先，否则用 onOpen 回调 */
  detailHref?: string;
  onOpen?: (niche: NicheCardData) => void;
  /** watch 按钮：onWatch 回调；不传则隐藏该操作 */
  onWatch?: (niche: NicheCardData) => void;
  /** 多选模式：勾选状态 + 切换 */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  /** 紧凑模式：mini radar 更小、隐藏 rationale */
  compact?: boolean;
  /** 自定义右上角徽章颜色覆盖（默认按 score 分档） */
  className?: string;
}

const TONE_BY_SCORE = (pct: number) =>
  pct >= 75
    ? 'bg-emerald-100 text-emerald-700 border-emerald-300'
    : pct >= 50
    ? 'bg-claude-50 text-claude-700 border-claude-200'
    : 'bg-cream-100 text-ink-500 border-cream-400';

export function NicheCard({
  niche,
  detailHref,
  onOpen,
  onWatch,
  selectable,
  selected,
  onToggleSelect,
  compact,
  className,
}: NicheCardProps) {
  const [hovering, setHovering] = useState(false);

  const pct = Math.round((niche.scores.overall ?? 0) * 100);
  const tone = TONE_BY_SCORE(pct);

  const radarDims = useMemo(
    () => [
      { key: 'demand', label: '需求', value: pctOf(niche.scores.demand) },
      { key: 'competition', label: '竞争', value: pctOf(niche.scores.competition) },
      { key: 'seasonality', label: '季节', value: pctOf(niche.scores.seasonality) },
      { key: 'barrier', label: '壁垒', value: pctOf(niche.scores.barrier) },
    ],
    [niche.scores],
  );

  const delta =
    niche.previousOverall != null
      ? Math.round((niche.scores.overall - niche.previousOverall) * 100)
      : null;

  return (
    <div
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      className={[
        'group relative bg-white border border-cream-400 rounded-2xl p-5 flex flex-col',
        'transition-all duration-200',
        'hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5',
        selected ? 'ring-2 ring-claude-orange border-claude-orange' : '',
        className ?? '',
      ].join(' ')}
    >
      {/* ── 顶栏 ─────────────────────────────────────────── */}
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0 flex-1">
          {selectable && (
            <label className="flex items-center gap-2 mb-2 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={!!selected}
                onChange={() => onToggleSelect?.(niche.id)}
                className="w-3.5 h-3.5 accent-claude-orange"
              />
              <span className="text-[10px] uppercase tracking-eyebrow text-ink-500">
                对比候选
              </span>
            </label>
          )}
          <h3 className="font-serif text-base text-ink-900 tracking-tightish truncate">
            {niche.label}
          </h3>
          {niche.asinCount != null && (
            <div className="text-[11px] text-ink-500 mt-0.5">
              {niche.asinCount} ASIN
            </div>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {delta != null && (
            <DeltaBadge delta={delta} />
          )}
          <div
            className={[
              'w-12 h-12 rounded-xl border flex flex-col items-center justify-center font-serif shrink-0',
              tone,
            ].join(' ')}
            title={`综合分 ${pct}/100`}
          >
            <div className="text-base leading-none">{pct}</div>
            <div className="text-[9px] uppercase tracking-wider opacity-70 mt-0.5">score</div>
          </div>
        </div>
      </div>

      {/* ── 主体：mini radar + brief snippet ────────────────── */}
      <div className="flex items-center gap-4 mb-3">
        <ScoreRadar
          dimensions={radarDims}
          size={compact ? 96 : 128}
          color="#CC785C"
          rings={3}
          labelSize={9}
        />
        {!compact && (
          <div className="flex-1 min-w-0">
            {niche.rationale ? (
              <p className="text-xs text-ink-600 leading-relaxed line-clamp-3">
                {niche.rationale}
              </p>
            ) : (
              <p className="text-xs text-ink-400 italic">暂无 brief 摘要</p>
            )}
          </div>
        )}
      </div>

      {/* ── hover-revealed action bar ───────────────────────── */}
      <div
        className={[
          'border-t border-cream-200 pt-3 mt-auto flex items-center justify-end gap-2',
          'transition-opacity',
          hovering ? 'opacity-100' : 'opacity-60 group-hover:opacity-100',
        ].join(' ')}
      >
        {onWatch && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onWatch(niche);
            }}
            className="px-3 py-1.5 text-xs text-ink-700 bg-cream-100 hover:bg-cream-200 border border-cream-400 rounded-md font-medium"
            title="加入 Watchlist"
          >
            ★ Watch
          </button>
        )}
        {detailHref ? (
          <Link
            href={detailHref}
            className="px-3 py-1.5 text-xs text-cream-50 bg-ink-900 hover:bg-ink-800 rounded-md font-medium inline-flex items-center gap-1"
          >
            详情 <span aria-hidden>→</span>
          </Link>
        ) : onOpen ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(niche);
            }}
            className="px-3 py-1.5 text-xs text-cream-50 bg-ink-900 hover:bg-ink-800 rounded-md font-medium inline-flex items-center gap-1"
          >
            详情 <span aria-hidden>→</span>
          </button>
        ) : null}
      </div>

      {/* underline accent */}
      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </div>
  );
}

export default NicheCard;

function pctOf(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v * 100)));
}

function DeltaBadge({ delta }: { delta: number }) {
  if (delta === 0) {
    return (
      <span
        className="px-1.5 py-0.5 text-[10px] rounded-full border border-cream-400 bg-cream-50 text-ink-500"
        title="较上次无变化"
      >
        ±0
      </span>
    );
  }
  const positive = delta > 0;
  return (
    <span
      className={[
        'px-1.5 py-0.5 text-[10px] rounded-full border font-medium',
        positive
          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
          : 'bg-rose-50 text-rose-700 border-rose-200',
      ].join(' ')}
      title={`较上次 ${positive ? '上升' : '下降'} ${Math.abs(delta)} 分`}
    >
      {positive ? '▲' : '▼'} {Math.abs(delta)}
    </span>
  );
}
