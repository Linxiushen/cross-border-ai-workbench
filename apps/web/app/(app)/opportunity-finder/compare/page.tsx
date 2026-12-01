'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { request, ApiError } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { ScoreRadar, type RadarSeries } from '@/components/opportunity-finder/score-radar';

/**
 * Opportunity Finder — Niche Compare 页面
 *
 *   /opportunity-finder/compare?ids=<nicheId1>,<nicheId2>,<nicheId3>
 *
 * 设计：
 *   - 最多对比 3 个 niche，颜色固定为 claude-orange / emerald / indigo
 *   - 顶部：合并 radar overlay（4 轴：需求 / 竞争 / 季节 / 壁垒）
 *   - 中部：side-by-side 评分表 (每行一个维度，列是 niche)
 *   - 底部：每个 niche 的 brief 摘要 (rationale + 最后一次生成的 brief)
 *
 * 数据获取：
 *   - 由于没有 batch /niches?ids= 端点，先拉一次 /scans?limit=100 把所有 niche
 *     扫一遍（同 user 范围最近 100 次扫描，足够覆盖任何对比候选）。
 *   - 若仍找不到，回退去 /scans/:scanId 全量获取。
 */

const COMPARE_COLORS = ['#9383BC', '#0F766E', '#4F46E5']; // orange / teal / indigo
const COMPARE_LABELS = ['A', 'B', 'C'];

type Niche = {
  id: string;
  scanId: string;
  label: string;
  asinIds: string[];
  scoreOverall: number;
  scoreDemand: number;
  scoreCompetition: number;
  scoreSeasonality: number;
  scoreBarrier: number;
  rationale: string;
};

type Scan = {
  id: string;
  seedQuery: string | null;
  category: string | null;
  marketplace: string;
  topNiches?: Niche[];
};

type Brief = {
  id: string;
  nicheId: string;
  avatar: { age: string; gender: string; lifestyle: string; painPoints: string[] };
  painPoints: string[];
  competitorWeaknesses: string[];
  recommendedUSPs: string[];
};

export default function ComparePage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ComparePageInner />
    </Suspense>
  );
}

function ComparePageInner() {
  const params = useSearchParams();
  const router = useRouter();

  const ids = useMemo(() => {
    const raw = params.get('ids') ?? '';
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3);
  }, [params]);

  const [niches, setNiches] = useState<Niche[]>([]);
  const [briefs, setBriefs] = useState<Record<string, Brief | null>>({});
  const [loading, setLoading] = useState(true);
  const [briefLoading, setBriefLoading] = useState<Record<string, boolean>>({});

  // ── 拉数据 ───────────────────────────────────────────────
  const loadNiches = useCallback(async () => {
    if (ids.length === 0) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // 一次性吃 100 条 scan，提取 topNiches & 全量 niches
      const res = await request<{ items: Scan[] }>('/opportunity-finder/scans?limit=100');
      const flat: Niche[] = [];
      for (const s of res.items ?? []) {
        for (const n of s.topNiches ?? []) flat.push(n);
      }

      // 找出哪些 id 还没找到 → 再 scan-level 拉一次
      const found = new Map(flat.map((n) => [n.id, n] as const));
      const missing = ids.filter((id) => !found.has(id));

      if (missing.length > 0) {
        // 兜底：尝试通过 listScans 已知的 scanId 拉全 niches
        const scanIds = Array.from(new Set((res.items ?? []).map((s) => s.id)));
        for (const scanId of scanIds) {
          if (missing.every((id) => found.has(id))) break;
          try {
            const detail = await request<{ niches: Niche[] }>(
              `/opportunity-finder/scans/${scanId}`,
            );
            for (const n of detail.niches ?? []) {
              if (!found.has(n.id)) found.set(n.id, n);
            }
          } catch {
            /* ignore single scan failure */
          }
        }
      }

      const ordered: Niche[] = [];
      for (const id of ids) {
        const n = found.get(id);
        if (n) ordered.push(n);
      }
      setNiches(ordered);
      if (ordered.length < ids.length) {
        toast.error(`${ids.length - ordered.length} 个 niche 未找到，已忽略`);
      }
    } catch (e: any) {
      if (!(e instanceof ApiError && e.status === 401)) {
        toast.error(e?.message ?? '加载对比数据失败');
      }
    } finally {
      setLoading(false);
    }
  }, [ids]);

  useEffect(() => {
    loadNiches();
  }, [loadNiches]);

  // ── brief: 按需展开 (默认 collapsed，省一次 LLM 调用) ─────
  const loadBrief = useCallback(async (nicheId: string) => {
    if (briefs[nicheId] !== undefined) return; // already loaded or attempted
    setBriefLoading((m) => ({ ...m, [nicheId]: true }));
    try {
      const res = await request<{ brief: Brief }>(
        `/opportunity-finder/niches/${nicheId}/brief`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setBriefs((b) => ({ ...b, [nicheId]: res.brief }));
    } catch (e: any) {
      toast.error(e?.message ?? 'brief 加载失败');
      setBriefs((b) => ({ ...b, [nicheId]: null }));
    } finally {
      setBriefLoading((m) => ({ ...m, [nicheId]: false }));
    }
  }, [briefs]);

  // ── radar series ─────────────────────────────────────────
  const radarSeries: RadarSeries[] = useMemo(() => {
    return niches.map((n, i) => ({
      name: n.label,
      color: COMPARE_COLORS[i] ?? '#999',
      values: [
        clampPct(n.scoreDemand * 100),
        clampPct(n.scoreCompetition * 100),
        clampPct(n.scoreSeasonality * 100),
        clampPct(n.scoreBarrier * 100),
      ],
    }));
  }, [niches]);

  // ── 移除单个 niche ───────────────────────────────────────
  const removeNiche = (id: string) => {
    const newIds = ids.filter((x) => x !== id);
    if (newIds.length === 0) {
      router.push('/opportunity-finder');
      return;
    }
    router.replace(`/opportunity-finder/compare?ids=${newIds.join(',')}`);
  };

  // ── 渲染 ─────────────────────────────────────────────────
  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* header */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Opportunity Finder · Compare
        </div>
        <div className="flex items-baseline justify-between gap-4 flex-wrap">
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
            Niche 对比
          </h1>
          <Link
            href="/opportunity-finder"
            className="text-xs text-ink-500 hover:text-claude-orange"
          >
            ← 返回扫描列表
          </Link>
        </div>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          最多三组 niche 同台 PK · 雷达叠加 + 分项评分表 + brief 摘要
        </p>
      </div>

      {ids.length === 0 ? (
        <EmptyHint />
      ) : loading ? (
        <PageSkeleton />
      ) : niches.length === 0 ? (
        <EmptyHint label="所选 niche 都未在最近 100 次扫描里找到" />
      ) : (
        <>
          {/* legend (slot identifier) */}
          <div className="mb-5 flex flex-wrap gap-2">
            {niches.map((n, i) => (
              <div
                key={n.id}
                className="inline-flex items-center gap-2 px-3 py-1.5 bg-white border border-cream-400 rounded-full text-xs"
              >
                <span
                  aria-hidden
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: COMPARE_COLORS[i] }}
                />
                <span className="font-medium text-ink-800">
                  {COMPARE_LABELS[i]} · {n.label}
                </span>
                <button
                  type="button"
                  onClick={() => removeNiche(n.id)}
                  className="text-ink-400 hover:text-rose-600"
                  title="从对比中移除"
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          {/* radar */}
          <section className="mb-8 bg-white border border-cream-400 rounded-2xl p-6 shadow-soft">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-serif text-lg text-ink-900 tracking-tightish">
                四维评分雷达
              </h2>
              <span className="text-[11px] text-ink-400">
                值域 0..100 · 越大越好
              </span>
            </div>
            <div className="flex items-center justify-center">
              <ScoreRadar
                size={360}
                axes={['需求', '竞争', '季节', '壁垒']}
                series={radarSeries}
                rings={4}
                labelSize={11}
              />
            </div>
          </section>

          {/* score table */}
          <section className="mb-8 bg-white border border-cream-400 rounded-2xl p-6 shadow-soft overflow-x-auto">
            <h2 className="font-serif text-lg text-ink-900 tracking-tightish mb-4">
              分项评分对比
            </h2>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-eyebrow text-ink-500 border-b border-cream-300">
                  <th className="text-left font-medium py-2 pr-3">维度</th>
                  {niches.map((n, i) => (
                    <th
                      key={n.id}
                      className="text-left font-medium py-2 pr-3"
                    >
                      <span
                        className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle"
                        style={{ backgroundColor: COMPARE_COLORS[i] }}
                      />
                      {COMPARE_LABELS[i]} · {n.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                <ScoreRow label="综合" niches={niches} pick={(n) => n.scoreOverall} highlight />
                <ScoreRow label="需求" niches={niches} pick={(n) => n.scoreDemand} />
                <ScoreRow label="竞争" niches={niches} pick={(n) => n.scoreCompetition} />
                <ScoreRow label="季节" niches={niches} pick={(n) => n.scoreSeasonality} />
                <ScoreRow label="壁垒" niches={niches} pick={(n) => n.scoreBarrier} />
                <tr className="text-xs text-ink-600">
                  <td className="py-2 pr-3 font-medium">ASIN 数</td>
                  {niches.map((n) => (
                    <td key={n.id} className="py-2 pr-3 text-ink-700">
                      {Array.isArray(n.asinIds) ? n.asinIds.length : 0}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </section>

          {/* brief per niche */}
          <section>
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="font-serif text-lg text-ink-900 tracking-tightish">
                Brief 摘要
              </h2>
              <span className="text-[11px] text-ink-400">点击展开 AI brief</span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {niches.map((n, i) => (
                <BriefCard
                  key={n.id}
                  niche={n}
                  color={COMPARE_COLORS[i]}
                  label={COMPARE_LABELS[i]}
                  brief={briefs[n.id]}
                  loading={!!briefLoading[n.id]}
                  onExpand={() => loadBrief(n.id)}
                />
              ))}
            </div>
          </section>
        </>
      )}
    </main>
  );
}

/* ──────────────── sub-components ──────────────── */

function ScoreRow({
  label, niches, pick, highlight,
}: {
  label: string;
  niches: Niche[];
  pick: (n: Niche) => number;
  highlight?: boolean;
}) {
  const values = niches.map(pick);
  const maxV = Math.max(...values);
  return (
    <tr className={highlight ? 'bg-claude-50/50' : ''}>
      <td className={['py-2 pr-3 font-medium', highlight ? 'text-ink-900' : 'text-ink-700'].join(' ')}>
        {label}
      </td>
      {niches.map((n, i) => {
        const v = values[i];
        const pct = clampPct(v * 100);
        const isMax = v === maxV && niches.length > 1;
        return (
          <td key={n.id} className="py-2 pr-3 align-middle">
            <div className="flex items-center gap-2">
              <div className="flex-1 h-1.5 bg-cream-200 rounded-full overflow-hidden min-w-[60px]">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: COMPARE_COLORS[i] ?? '#999',
                  }}
                />
              </div>
              <span
                className={[
                  'text-xs tabular-nums w-9 text-right',
                  isMax ? 'text-ink-900 font-semibold' : 'text-ink-600',
                ].join(' ')}
              >
                {pct}
                {isMax && niches.length > 1 && (
                  <span aria-hidden className="text-claude-orange ml-0.5">★</span>
                )}
              </span>
            </div>
          </td>
        );
      })}
    </tr>
  );
}

function BriefCard({
  niche, color, label, brief, loading, onExpand,
}: {
  niche: Niche;
  color: string;
  label: string;
  brief: Brief | null | undefined;
  loading: boolean;
  onExpand: () => void;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 flex flex-col">
      <div className="flex items-center gap-2 mb-3">
        <span
          className="inline-block w-2.5 h-2.5 rounded-full"
          style={{ backgroundColor: color }}
        />
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
          {label}
        </div>
      </div>
      <h3 className="font-serif text-base text-ink-900 mb-1 tracking-tightish truncate">
        {niche.label}
      </h3>
      {niche.rationale && (
        <p className="text-xs text-ink-600 leading-relaxed mb-3 line-clamp-3 border-l-2 border-cream-300 pl-2">
          {niche.rationale}
        </p>
      )}

      {brief === undefined ? (
        <button
          type="button"
          onClick={onExpand}
          disabled={loading}
          className="mt-auto px-3 py-2 text-xs bg-cream-100 hover:bg-cream-200 border border-cream-400 rounded-lg text-ink-700 font-medium disabled:opacity-50"
        >
          {loading ? '加载中…' : '展开 AI brief →'}
        </button>
      ) : brief === null ? (
        <div className="mt-auto text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-md p-2">
          brief 生成失败
          <button
            type="button"
            onClick={onExpand}
            className="ml-2 underline text-rose-700"
          >
            重试
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3 text-xs">
          <MiniSection title="客户画像">
            <div className="text-ink-700">
              {brief.avatar.age} · {brief.avatar.gender} · {brief.avatar.lifestyle}
            </div>
          </MiniSection>
          <MiniSection title="痛点">
            <ul className="text-ink-700 list-disc list-inside space-y-0.5">
              {(brief.painPoints ?? []).slice(0, 3).map((p, idx) => (
                <li key={idx}>{p}</li>
              ))}
            </ul>
          </MiniSection>
          <MiniSection title="USP">
            <ul className="text-ink-700 list-disc list-inside space-y-0.5">
              {(brief.recommendedUSPs ?? []).slice(0, 3).map((u, idx) => (
                <li key={idx}>{u}</li>
              ))}
            </ul>
          </MiniSection>
        </div>
      )}
    </div>
  );
}

function MiniSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
        {title}
      </div>
      {children}
    </div>
  );
}

function EmptyHint({ label }: { label?: string }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
      <div className="text-4xl mb-3" aria-hidden>≡</div>
      <div className="font-serif text-lg text-ink-900 mb-1">
        {label ?? '尚未选择对比对象'}
      </div>
      <div className="text-sm text-ink-500 mb-5">
        回到扫描列表，勾选 2~3 个 niche 加入对比
      </div>
      <Link
        href="/opportunity-finder"
        className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
      >
        前往选品发现 →
      </Link>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <div className="h-64 bg-white border border-cream-400 rounded-2xl animate-pulse" />
      <div className="h-48 bg-white border border-cream-400 rounded-2xl animate-pulse" />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-56 bg-white border border-cream-400 rounded-2xl animate-pulse" />
        ))}
      </div>
    </div>
  );
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}
