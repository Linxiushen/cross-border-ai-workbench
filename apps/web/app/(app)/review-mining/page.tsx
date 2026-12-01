'use client';

import { useCallback, useEffect, useMemo, useState, Suspense } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { EmptyState as UiEmptyState, EmptySearch } from '@/components/ui/empty-state';
import { SkeletonText } from '@/components/ui/skeleton';
import { DataProvenanceBanner } from '@/components/ui/data-provenance-badge';
import { extractProvenance, type Provenance } from '@/lib/provenance';

// ─────────────────────────────────────────────────────────────────────
// Types (mirror server shapes — kept lightweight, intentionally loose)
// ─────────────────────────────────────────────────────────────────────
type ThemeKind = 'painPoint' | 'feature' | 'usage' | 'praise';

interface Theme {
  id: string;
  label: string;
  kind: ThemeKind;
  summary: string;
  supportCount: number;
  exemplarReviewIds: string[];
}

interface ThemeReport {
  id: string;
  asin: string;
  marketplace: string;
  overallSentiment: 'positive' | 'neutral' | 'negative' | 'mixed';
  narrative: string;
  generatedAt: string;
  themes: Theme[];
  painPoints: Theme[];
  featureRequests: Theme[];
  usageScenarios: Theme[];
  praise: Theme[];
}

interface Review {
  id: string;
  rating: number;
  title?: string | null;
  body?: string | null;
  sentiment?: 'positive' | 'neutral' | 'negative' | null;
  emotion?: string | null;
  postedAt: string;
  verifiedPurchase: boolean;
}

const MARKETPLACES = ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA', 'MX', 'AU'] as const;

// ─────────────────────────────────────────────────────────────────────
// API helpers — all routes are JWT-guarded; we read token from localStorage.
// ─────────────────────────────────────────────────────────────────────
const API = '/api/v1/review-mining';

function authHeaders(): HeadersInit {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function postJSON<T>(url: string, body: any): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json();
}

async function getJSON<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json();
}

// ─────────────────────────────────────────────────────────────────────
// Page shell — Suspense wrapper matches project convention.
// ─────────────────────────────────────────────────────────────────────
export default function ReviewMiningPage() {
  return (
    <Suspense fallback={null}>
      <ReviewMiningInner />
    </Suspense>
  );
}

function ReviewMiningInner() {
  const [asin, setAsin] = useState('');
  const [marketplace, setMarketplace] = useState<(typeof MARKETPLACES)[number]>('US');
  const [activeAsin, setActiveAsin] = useState<string | null>(null);
  const [report, setReport] = useState<ThemeReport | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reviewTotal, setReviewTotal] = useState(0);
  // review-mining.ingestReviews stubs 8-32 fake reviews when SP-API isn't bound
  // (audit Gap 3 — HIGH leak). Banner makes the synthetic origin explicit.
  const [provenance, setProvenance] = useState<Provenance | null>(null);
  const [loading, setLoading] = useState<'idle' | 'ingesting' | 'clustering' | 'fetching'>('idle');
  const [sentimentFilter, setSentimentFilter] = useState<'all' | 'positive' | 'neutral' | 'negative'>('all');
  const [draftId, setDraftId] = useState('');

  // ───── load latest report for an ASIN ─────
  const loadReport = useCallback(async (a: string) => {
    setLoading('fetching');
    try {
      const r = await getJSON<ThemeReport>(`${API}/reports/${encodeURIComponent(a)}`);
      setReport(r);
      setActiveAsin(a);
      setProvenance(extractProvenance(r) ?? null);
    } catch (e: any) {
      if (/404|not found/i.test(e.message)) {
        setReport(null);
        setActiveAsin(a);
        toast.info(`暂未有 ${a} 的报告,点击"分析评论"生成`);
      } else {
        toast.error(`加载失败: ${e.message}`);
      }
    } finally {
      setLoading('idle');
    }
  }, []);

  // ───── load reviews (paginated, filtered) ─────
  const loadReviews = useCallback(async (a: string, sent: typeof sentimentFilter) => {
    try {
      const sQ = sent === 'all' ? '' : `&sentiment=${sent}`;
      const r = await getJSON<{ rows: Review[]; total: number }>(
        `${API}/reviews?asin=${encodeURIComponent(a)}&page=1&pageSize=25${sQ}`,
      );
      setReviews(r.rows);
      setReviewTotal(r.total);
    } catch {
      // soft fail — empty state already covers this
    }
  }, []);

  useEffect(() => {
    if (activeAsin) loadReviews(activeAsin, sentimentFilter);
  }, [activeAsin, sentimentFilter, loadReviews]);

  // ───── actions ─────
  const onIngest = async () => {
    if (!asin.trim()) {
      toast.error('请输入 ASIN');
      return;
    }
    setLoading('ingesting');
    try {
      const r = await postJSON<{ jobId: string; queued: number }>(`${API}/ingest`, {
        asin: asin.trim(),
        marketplace,
      });
      toast.success(`已入队 ${r.queued} 条评论 (${r.jobId})`);
      setActiveAsin(asin.trim());
    } catch (e: any) {
      toast.error(`采集失败: ${e.message}`);
    } finally {
      setLoading('idle');
    }
  };

  const onCluster = async () => {
    const a = (activeAsin ?? asin).trim();
    if (!a) {
      toast.error('请输入 ASIN');
      return;
    }
    setLoading('clustering');
    try {
      const r = await postJSON<ThemeReport>(`${API}/cluster`, { asin: a });
      setReport(r);
      setActiveAsin(a);
      setProvenance(extractProvenance(r) ?? null);
      toast.success(`已生成 ${r.themes.length} 个主题`);
    } catch (e: any) {
      toast.error(`分析失败: ${e.message}`);
    } finally {
      setLoading('idle');
    }
  };

  const onPushToListing = async () => {
    if (!report) return;
    if (!draftId.trim()) {
      toast.error('请填写 Listing draft id');
      return;
    }
    try {
      const r = await postJSON<{ suggestionsCreated: number }>(
        `${API}/reports/${report.id}/push-to-listing`,
        { draftId: draftId.trim() },
      );
      toast.success(`已推送 ${r.suggestionsCreated} 条痛点建议到 Listing Studio`);
    } catch (e: any) {
      toast.error(`推送失败: ${e.message}`);
    }
  };

  const onQuickLoad = async () => {
    if (!asin.trim()) {
      toast.error('请输入 ASIN');
      return;
    }
    await loadReport(asin.trim());
  };

  // ───── derived ─────
  const sentimentScore = useMemo(() => {
    if (!report) return null;
    switch (report.overallSentiment) {
      case 'positive':
        return 82;
      case 'mixed':
        return 55;
      case 'neutral':
        return 50;
      case 'negative':
        return 22;
      default:
        return 50;
    }
  }, [report]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* ── header ─────────────────────────────────────── */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Review Mining · VOC
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">评论挖掘</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          自动抓取评论 → 情感打分 → 主题聚类 → 痛点抽取,一键推送到 Listing Studio。
        </p>
        <DataProvenanceBanner provenance={provenance} className="mt-4" />
      </div>

      {/* ── controls row ────────────────────────────────── */}
      <div className="mb-6 bg-white border border-cream-400 rounded-2xl p-5">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5">
            <label htmlFor="review-asin" className="block text-[11px] uppercase tracking-eyebrow font-medium text-ink-500 mb-1">
              ASIN
            </label>
            <input
              type="text"
              id="review-asin"
              value={asin}
              onChange={(e) => setAsin(e.target.value.toUpperCase())}
              placeholder="B0CXYZ1234"
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="review-marketplace" className="block text-[11px] uppercase tracking-eyebrow font-medium text-ink-500 mb-1">
              市场
            </label>
            <select
              id="review-marketplace"
              value={marketplace}
              onChange={(e) => setMarketplace(e.target.value as any)}
              className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
            >
              {MARKETPLACES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-4 flex items-end gap-2">
            <button
              onClick={onQuickLoad}
              disabled={loading !== 'idle'}
              className="px-3 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-400 rounded-lg text-sm text-ink-700 disabled:opacity-60"
            >
              加载报告
            </button>
            <button
              onClick={onIngest}
              disabled={loading !== 'idle'}
              className="px-3 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-400 rounded-lg text-sm text-ink-700 disabled:opacity-60"
            >
              {loading === 'ingesting' ? '采集中…' : '采集评论'}
            </button>
            <button
              onClick={onCluster}
              disabled={loading !== 'idle'}
              className="px-3 py-2 bg-claude-orange hover:opacity-90 text-white rounded-lg text-sm font-medium disabled:opacity-60"
            >
              {loading === 'clustering' ? '分析中…' : '分析评论'}
            </button>
          </div>
        </div>
      </div>

      {/* ── empty / loading state ─────────────────────── */}
      {!report && loading === 'idle' && (
        <EmptyState onSampleClick={() => setAsin('B0CDEMOXYZ')} />
      )}
      {loading === 'clustering' && (
        <div className="bg-white border border-cream-400 rounded-2xl p-8 space-y-3" role="status" aria-label="分析评论中">
          <div className="text-claude-orange text-sm">运行 VOC pipeline 中 · embedding 聚类 + LLM 主题打标 · 通常 15-30 秒</div>
          <SkeletonText lines={4} />
        </div>
      )}

      {/* ── report body ──────────────────────────────── */}
      {report && (
        <>
          {/* sentiment gauge + meta */}
          <section className="mb-6 bg-white border border-cream-400 rounded-2xl p-6">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <div className="text-[11px] uppercase tracking-eyebrow font-medium text-ink-500 mb-1">
                  {report.asin} · {report.marketplace}
                </div>
                <h2 className="font-serif text-xl text-ink-900 mb-1">
                  整体情感:{' '}
                  <SentimentBadge sentiment={report.overallSentiment} />
                </h2>
                <p className="text-sm text-ink-600 leading-relaxed mt-2 max-w-3xl">{report.narrative}</p>
              </div>
              <SentimentGauge score={sentimentScore ?? 50} />
            </div>
          </section>

          {/* pain points — top, with push-to-listing CTA */}
          <section className="mb-6 bg-white border border-cream-400 rounded-2xl p-6">
            <div className="flex items-center justify-between mb-4 gap-3">
              <h3 className="font-serif text-lg text-ink-900 tracking-tightish">
                痛点 <span className="text-ink-400 text-sm">({report.painPoints.length})</span>
              </h3>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={draftId}
                  onChange={(e) => setDraftId(e.target.value)}
                  placeholder="Listing draft id (UUID)"
                  className="px-3 py-1.5 bg-white border border-cream-400 rounded-lg text-xs text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 w-56"
                />
                <button
                  onClick={onPushToListing}
                  disabled={!report.painPoints.length}
                  className="px-3 py-1.5 bg-claude-orange hover:opacity-90 text-white rounded-lg text-xs font-medium disabled:opacity-60"
                >
                  推送到 Listing Studio
                </button>
              </div>
            </div>
            {report.painPoints.length === 0 ? (
              <div className="text-sm text-ink-500">未发现明显痛点 — 这是好消息。</div>
            ) : (
              <ul className="space-y-3">
                {report.painPoints.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-start gap-3 px-3 py-2 bg-cream-100/60 border border-cream-300 rounded-lg"
                  >
                    <span className="text-red-500 mt-0.5" aria-hidden>
                      ●
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-ink-900">{p.label}</div>
                      <div className="text-xs text-ink-500 mt-0.5 leading-relaxed">{p.summary}</div>
                    </div>
                    <span className="text-xs text-ink-400 whitespace-nowrap">
                      {p.supportCount} 条评论
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* feature requests + usage + praise — accordion */}
          <ThemeGroup title="功能请求" themes={report.featureRequests} accent="text-blue-600" />
          <ThemeGroup title="使用场景" themes={report.usageScenarios} accent="text-emerald-600" />
          <ThemeGroup title="称赞" themes={report.praise} accent="text-amber-600" />

          {/* raw reviews list */}
          <section className="mb-6 bg-white border border-cream-400 rounded-2xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-serif text-lg text-ink-900 tracking-tightish">
                原始评论 <span className="text-ink-400 text-sm">({reviewTotal})</span>
              </h3>
              <div className="flex items-center gap-1.5">
                {(['all', 'positive', 'neutral', 'negative'] as const).map((s) => (
                  <button
                    key={s}
                    onClick={() => setSentimentFilter(s)}
                    className={`px-2.5 py-1 rounded-full text-[11px] border ${
                      sentimentFilter === s
                        ? 'bg-claude-orange text-white border-claude-orange'
                        : 'bg-white text-ink-600 border-cream-400 hover:bg-cream-100'
                    }`}
                  >
                    {s === 'all' ? '全部' : s === 'positive' ? '好评' : s === 'neutral' ? '中评' : '差评'}
                  </button>
                ))}
              </div>
            </div>
            {reviews.length === 0 ? (
              <div className="text-sm text-ink-500">当前筛选下没有评论。</div>
            ) : (
              <ul className="divide-y divide-cream-200">
                {reviews.map((r) => (
                  <li key={r.id} className="py-3">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-amber-500 text-sm" aria-hidden>
                        {'★'.repeat(r.rating)}
                        <span className="text-cream-400">{'★'.repeat(5 - r.rating)}</span>
                      </span>
                      {r.sentiment && <SentimentBadge sentiment={r.sentiment} />}
                      {r.verifiedPurchase && (
                        <span className="text-[10px] text-emerald-600 border border-emerald-200 bg-emerald-50 rounded px-1.5 py-0.5">
                          已购买
                        </span>
                      )}
                      <span className="text-[11px] text-ink-400 ml-auto">
                        {new Date(r.postedAt).toLocaleDateString()}
                      </span>
                    </div>
                    {r.title && (
                      <div className="text-sm font-medium text-ink-900 mb-0.5">{r.title}</div>
                    )}
                    <div className="text-xs text-ink-600 leading-relaxed">{r.body}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="text-[11px] text-ink-400 text-center">
            报告生成于 {new Date(report.generatedAt).toLocaleString()} · ID {report.id}
          </div>
        </>
      )}
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Empty state
// ─────────────────────────────────────────────────────────────────────
function EmptyState({ onSampleClick }: { onSampleClick: () => void }) {
  return (
    <UiEmptyState
      variant="card"
      icon={<EmptySearch />}
      title="从一个 ASIN 开始"
      description="输入要分析的 ASIN,先「采集评论」再「分析评论」生成 VOC 报告。"
      action={{ label: '填入示例 ASIN', onClick: onSampleClick }}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────
// Theme accordion
// ─────────────────────────────────────────────────────────────────────
function ThemeGroup({
  title,
  themes,
  accent,
}: {
  title: string;
  themes: Theme[];
  accent: string;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  if (!themes.length) return null;
  return (
    <section className="mb-6 bg-white border border-cream-400 rounded-2xl p-6">
      <h3 className="font-serif text-lg text-ink-900 tracking-tightish mb-4">
        {title}{' '}
        <span className="text-ink-400 text-sm">({themes.length})</span>
      </h3>
      <ul className="space-y-2">
        {themes.map((t) => {
          const open = !!expanded[t.id];
          return (
            <li key={t.id} className="border border-cream-300 rounded-lg overflow-hidden">
              <button
                onClick={() => setExpanded((e) => ({ ...e, [t.id]: !open }))}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-cream-100/60"
              >
                <span className={`text-xs ${accent}`} aria-hidden>
                  {open ? '▾' : '▸'}
                </span>
                <span className="flex-1 text-sm text-ink-900">{t.label}</span>
                <span className="text-[11px] text-ink-400">{t.supportCount} 条</span>
              </button>
              {open && (
                <div className="px-4 pt-2 pb-3 bg-cream-100/40 border-t border-cream-300">
                  <p className="text-xs text-ink-600 leading-relaxed">{t.summary}</p>
                  {t.exemplarReviewIds.length > 0 && (
                    <div className="mt-2 text-[11px] text-ink-400">
                      代表评论: {t.exemplarReviewIds.slice(0, 5).join(', ')}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Sentiment badge + gauge
// ─────────────────────────────────────────────────────────────────────
function SentimentBadge({ sentiment }: { sentiment: string }) {
  const cfg: Record<string, { bg: string; text: string; label: string }> = {
    positive: { bg: 'bg-emerald-50 border-emerald-200', text: 'text-emerald-700', label: '正面' },
    neutral: { bg: 'bg-cream-100 border-cream-300', text: 'text-ink-600', label: '中性' },
    negative: { bg: 'bg-red-50 border-red-200', text: 'text-red-700', label: '负面' },
    mixed: { bg: 'bg-amber-50 border-amber-200', text: 'text-amber-700', label: '混合' },
  };
  const c = cfg[sentiment] ?? cfg.neutral;
  return (
    <span className={`inline-block text-[11px] px-2 py-0.5 rounded-full border ${c.bg} ${c.text}`}>
      {c.label}
    </span>
  );
}

function SentimentGauge({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, score));
  const hue = (clamped / 100) * 120; // 0 (red) → 120 (green)
  return (
    <div className="flex items-center gap-3">
      <div className="relative w-28 h-28">
        <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
          <circle cx="50" cy="50" r="42" stroke="#F4ECDF" strokeWidth="10" fill="none" />
          <circle
            cx="50"
            cy="50"
            r="42"
            stroke={`hsl(${hue}, 70%, 48%)`}
            strokeWidth="10"
            fill="none"
            strokeLinecap="round"
            strokeDasharray={`${(clamped / 100) * 264} 264`}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <div className="font-serif text-2xl text-ink-900">{clamped}</div>
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">分</div>
        </div>
      </div>
    </div>
  );
}
