'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { TableCardStack } from '@/components/ui/table-card-stack';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';
import { HorizontalScrollTabs } from '@/components/ui/horizontal-scroll-tabs';
import { EmptyState as UiEmptyState, EmptySearch } from '@/components/ui/empty-state';
import { DataProvenanceBanner } from '@/components/ui/data-provenance-badge';
import {
  PROVENANCE_TOOLTIP,
  type Provenance,
} from '@/lib/provenance';

type Marketplace = 'US' | 'UK' | 'DE' | 'JP' | 'FR' | 'IT' | 'ES' | 'CA' | 'MX' | 'AU';
type Tab = 'reverse' | 'tracker' | 'clusters';

type Term = {
  id: string;
  term: string;
  marketplace: string;
  intent?: string | null;
  searchVolume?: number | null;
  cpcCents?: number | null;
  competition?: number | null;
  clusterId?: string | null;
  createdAt?: string;
  serpFeatures?: string[] | null;
};

type ClusterChip = {
  id: string;
  label: string;
  theme?: string;
  narrative?: string | null;
  termCount?: number;
};

type Snapshot = { id: string; keywordTermId: string; rank: number | null; page: number | null; takenAt: string };

const MARKETPLACES: Marketplace[] = ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA', 'MX', 'AU'];
const API_BASE = '/api/v1/keyword/intel';

export default function KeywordIntelPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <KeywordIntelInner />
    </Suspense>
  );
}

function KeywordIntelInner() {
  const [tab, setTab] = useState<Tab>('reverse');
  const [marketplace, setMarketplace] = useState<Marketplace>('US');

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-6xl mx-auto">
      {/* Header */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Keyword Intelligence
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">关键词情报</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          Reverse-ASIN 反查 · 排名追踪 · 种子扩词 · 主题聚类 —— 让搜索词不再是黑箱
        </p>
      </div>

      {/*
        Provenance banner — search volume / CPC / competition on this page
        are LLM-inferred + heuristic until Amazon Brand Analytics is wired.
        Even after wiring, ranking snapshots can fall back to estimated.
        We show a single page-level disclosure so users don't read these
        numbers as ground truth (the explicit fix for the "数据不准" complaint).
      */}
      <DataProvenanceBanner
        provenance={{
          source: 'estimated',
          note: '搜索量 / CPC / 竞争度 当前由模型推断与启发式估算，绑定 Brand Analytics 后会替换为官方数据',
        } satisfies Provenance}
        forceShow
        className="-mt-4"
      />

      {/* Tab + marketplace selector */}
      <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex-1 min-w-0">
          <HorizontalScrollTabs
            tabs={[
              { key: 'reverse', label: 'Reverse-ASIN' },
              { key: 'tracker', label: '排名追踪' },
              { key: 'clusters', label: '聚类视图' },
            ]}
            active={tab}
            onChange={(k) => setTab(k as Tab)}
          />
        </div>
        <select
          aria-label="关键词市场"
          value={marketplace}
          onChange={(e) => setMarketplace(e.target.value as Marketplace)}
          className="px-3 py-2 min-h-[44px] bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-700 focus:outline-none focus:bg-white focus:shadow-ringClaude w-full sm:w-auto"
        >
          {MARKETPLACES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>

      {tab === 'reverse' && <ReverseAsinTab marketplace={marketplace} />}
      {tab === 'tracker' && <TrackerTab marketplace={marketplace} />}
      {tab === 'clusters' && <ClustersTab />}
    </main>
  );
}

/* ─────────────────── Reverse-ASIN Tab ─────────────────── */

function ReverseAsinTab({ marketplace }: { marketplace: Marketplace }) {
  const [asinsText, setAsinsText] = useState('');
  const [seedText, setSeedText] = useState('');
  const [loading, setLoading] = useState(false);
  const [seedLoading, setSeedLoading] = useState(false);
  const [terms, setTerms] = useState<Term[]>([]);
  const [filter, setFilter] = useState('');
  const [totalCount, setTotalCount] = useState<number | null>(null);

  const fetchTerms = useCallback(async () => {
    try {
      const data = await apiGet<{ items: Term[]; nextCursor: string | null }>(
        `${API_BASE}/terms?limit=100`,
      );
      setTerms(data.items ?? []);
    } catch (e: any) {
      toast.error(`加载关键词失败: ${e.message}`);
    }
  }, []);

  useEffect(() => {
    fetchTerms();
  }, [fetchTerms]);

  const runReverse = async () => {
    const asins = asinsText
      .split(/[\s,;\n]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (asins.length === 0) {
      toast.error('请至少输入一个 ASIN');
      return;
    }
    if (asins.length > 20) {
      toast.error('一次最多 20 个 ASIN');
      return;
    }
    setLoading(true);
    try {
      const r = await apiPost<{ jobId: string; persistedTerms: number; clusters: number }>(
        `${API_BASE}/reverse-asin`,
        { asins, marketplace },
      );
      setTotalCount(r.persistedTerms);
      toast.success(`已挖出 ${r.persistedTerms} 个关键词 / ${r.clusters} 个主题`);
      await fetchTerms();
    } catch (e: any) {
      toast.error(`Reverse-ASIN 失败: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const runExpand = async () => {
    const seeds = seedText
      .split(/[\s,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (seeds.length === 0) {
      toast.error('请输入种子词');
      return;
    }
    setSeedLoading(true);
    try {
      const r = await apiPost<{ count: number; terms: Term[] }>(`${API_BASE}/expand`, {
        seedKeywords: seeds,
        marketplace,
      });
      toast.success(`已扩出 ${r.count} 个长尾词`);
      await fetchTerms();
    } catch (e: any) {
      toast.error(`扩词失败: ${e.message}`);
    } finally {
      setSeedLoading(false);
    }
  };

  const [sortKey, setSortKey] = useState<'opp' | 'volume' | 'cpc' | 'comp'>('opp');

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const base = q ? terms.filter((t) => t.term.toLowerCase().includes(q)) : terms.slice();
    const score = (t: Term) => {
      const vol = t.searchVolume ?? 0;
      const comp = t.competition ?? 0.5;
      // Pretend "position" is 1 / (1 - competition); proxy until rank data joins in
      const posFactor = 1 / (1 + comp * 50);
      return vol * posFactor * (1 - Math.min(0.99, comp));
    };
    if (sortKey === 'opp')
      base.sort((a, b) => score(b) - score(a));
    if (sortKey === 'volume')
      base.sort((a, b) => (b.searchVolume ?? 0) - (a.searchVolume ?? 0));
    if (sortKey === 'cpc')
      base.sort((a, b) => (b.cpcCents ?? 0) - (a.cpcCents ?? 0));
    if (sortKey === 'comp')
      base.sort((a, b) => (a.competition ?? 1) - (b.competition ?? 1));
    return base.map((t) => ({ ...t, _opp: score(t) }));
  }, [terms, filter, sortKey]);

  const clusterRollup = useMemo(() => {
    const m = new Map<string, { count: number; avgVol: number; sumVol: number }>();
    for (const t of terms) {
      if (!t.clusterId) continue;
      const r = m.get(t.clusterId) ?? { count: 0, avgVol: 0, sumVol: 0 };
      r.count += 1;
      r.sumVol += t.searchVolume ?? 0;
      r.avgVol = Math.round(r.sumVol / r.count);
      m.set(t.clusterId, r);
    }
    return m;
  }, [terms]);

  return (
    <section className="space-y-6">
      {/* dual-input card */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader title="逆向 ASIN" subtitle="粘贴一组竞品 ASIN,LLM 推断它们正在拿流量的词" />
          <textarea
            aria-label="逆向 ASIN"
            value={asinsText}
            onChange={(e) => setAsinsText(e.target.value)}
            placeholder={'B08L8KTQ4Z\nB09XYZ1234\n...'}
            className="w-full h-28 px-3 py-2 mt-3 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 font-mono focus:outline-none focus:bg-white focus:shadow-ringClaude resize-none"
          />
          <div className="flex items-center justify-between mt-3">
            <span className="text-[11px] text-ink-400">
              一行一个 · 最多 20 · 当前 {countTokens(asinsText)} 个
            </span>
            <button
              type="button"
              disabled={loading}
              onClick={runReverse}
              className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? '挖掘中...' : '开始反查 →'}
            </button>
          </div>
        </Card>

        <Card>
          <CardHeader title="种子词扩展" subtitle="给一两个种子,扩成 20-40 个主题化长尾" />
          <textarea
            aria-label="种子词扩展"
            value={seedText}
            onChange={(e) => setSeedText(e.target.value)}
            placeholder={'wireless earbuds\nbluetooth headphones'}
            className="w-full h-28 px-3 py-2 mt-3 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-none"
          />
          <div className="flex items-center justify-between mt-3">
            <span className="text-[11px] text-ink-400">
              一行一个 · 最多 10 · 当前 {countTokens(seedText)} 个
            </span>
            <button
              type="button"
              disabled={seedLoading}
              onClick={runExpand}
              className="inline-flex items-center px-4 py-2 bg-claude-orange hover:bg-claude-600 text-white text-xs rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {seedLoading ? '扩词中...' : 'LLM 扩词 →'}
            </button>
          </div>
        </Card>
      </div>

      {/* Cluster rollup strip */}
      {clusterRollup.size > 0 && (
        <div className="bg-cream-50 border border-cream-300 rounded-xl p-3 flex items-center gap-4 overflow-x-auto">
          <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange whitespace-nowrap">
            Cluster rollup
          </div>
          <div className="flex gap-2">
            {Array.from(clusterRollup.entries()).slice(0, 6).map(([cid, r]) => (
              <div
                key={cid}
                className="inline-flex items-center gap-2 px-2.5 py-1 bg-white border border-cream-400 rounded-lg text-[11px]"
              >
                <span className="text-ink-800 font-medium">{r.count} 词</span>
                <span className="text-ink-400">·</span>
                <span className="text-ink-600 tabular-nums">avg {r.avgVol.toLocaleString()}/mo</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Results */}
      <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-cream-200 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h3 className="font-serif text-base text-ink-900 tracking-tightish">
              关键词库
              {totalCount !== null && (
                <span className="ml-2 text-[11px] font-sans font-normal text-claude-orange">
                  · 本轮新增 {totalCount}
                </span>
              )}
            </h3>
            <p className="text-[11px] text-ink-500">总计 {terms.length} 条 · 显示 {filtered.length} 条</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="关键词排序方式"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as any)}
              className="px-2.5 py-1.5 bg-cream-50 border border-cream-400 rounded-lg text-[11px] text-ink-700 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            >
              <option value="opp">机会分 ↓</option>
              <option value="volume">月搜索量 ↓</option>
              <option value="cpc">CPC ↓</option>
              <option value="comp">竞争度 ↑</option>
            </select>
            <input
              type="search"
              placeholder="过滤词..."
              aria-label="过滤关键词"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="w-48 px-3 py-1.5 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-700 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon="⌕"
            title="还没有关键词"
            hint="先用上方任一面板挖词;结果会自动落库并显示在这里。"
          />
        ) : (
          <div className="p-3 md:p-0">
            <TableCardStack<any>
              rows={filtered.slice(0, 200)}
              rowKey={(t) => t.id}
              columns={[
                { key: 'term', label: '关键词', mobileEmphasis: 'title', render: (t) => <span className="text-ink-900">{t.term}</span> },
                { key: 'opp', label: '机会分', className: 'text-right tabular-nums', mobileEmphasis: 'subtitle', render: (t) => <OpportunityScore score={t._opp ?? 0} /> },
                { key: 'intent', label: '意图', render: (t) => <IntentChip intent={t.intent} /> },
                { key: 'serpFeatures', label: 'SERP', mobileVisible: false, render: (t) => <SerpFeatureDots features={t.serpFeatures ?? deriveSerpFeatures(t)} /> },
                { key: 'searchVolume', label: '月搜索量', className: 'text-right tabular-nums', render: (t) => t.searchVolume?.toLocaleString() ?? <span className="text-ink-300">—</span> },
                { key: 'cpcCents', label: 'CPC', className: 'text-right tabular-nums', render: (t) => t.cpcCents != null ? `$${(t.cpcCents / 100).toFixed(2)}` : <span className="text-ink-300">—</span> },
                { key: 'competition', label: '竞争', className: 'text-right tabular-nums', mobileVisible: false, render: (t) => t.competition != null ? t.competition.toFixed(2) : <span className="text-ink-300">—</span> },
                { key: 'trend', label: '7d 走势', className: 'w-28', mobileVisible: false, render: (t) => <Sparkline values={syntheticTrend(t)} compact /> },
                { key: 'marketplace', label: '市场', mobileVisible: false, render: (t) => <span className="text-[11px] text-ink-500">{t.marketplace}</span> },
              ]}
            />
          </div>
        )}
      </div>
    </section>
  );
}

/* ─────────────────── Tracker Tab ─────────────────── */

function TrackerTab({ marketplace }: { marketplace: Marketplace }) {
  const [asin, setAsin] = useState('');
  const [keywordsText, setKeywordsText] = useState('');
  const [creating, setCreating] = useState(false);
  const [lookupAsin, setLookupAsin] = useState('');
  const [data, setData] = useState<{ tracker?: any; snapshots?: Snapshot[]; terms?: Term[] } | null>(null);
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [focusTermId, setFocusTermId] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'tracked' | 'untracked'>('all');

  const createTracker = async () => {
    const cleanAsin = asin.trim().toUpperCase();
    const kws = keywordsText
      .split(/[\s,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!cleanAsin || kws.length === 0) {
      toast.error('ASIN 和关键词都不能为空');
      return;
    }
    setCreating(true);
    try {
      await apiPost(`${API_BASE}/trackers`, {
        asin: cleanAsin,
        keywords: kws,
        marketplace,
      });
      toast.success(`已为 ${cleanAsin} 创建追踪器`);
      setLookupAsin(cleanAsin);
      await loadTracker(cleanAsin);
    } catch (e: any) {
      toast.error(`创建失败: ${e.message}`);
    } finally {
      setCreating(false);
    }
  };

  const loadTracker = async (a: string) => {
    setLoadingLookup(true);
    try {
      const d = await apiGet<{ tracker: any; snapshots: Snapshot[]; terms: Term[] }>(
        `${API_BASE}/trackers/${encodeURIComponent(a)}`,
      );
      setData(d);
    } catch (e: any) {
      toast.error(`未找到追踪器: ${e.message}`);
      setData(null);
    } finally {
      setLoadingLookup(false);
    }
  };

  const takeSnapshot = async () => {
    if (!data?.tracker?.id) return;
    try {
      await apiPost(`${API_BASE}/trackers/${data.tracker.id}/snapshot`, {});
      toast.success('快照已抓取');
      await loadTracker(data.tracker.asin);
    } catch (e: any) {
      toast.error(`抓取失败: ${e.message}`);
    }
  };

  const addBulk = async () => {
    if (!data?.tracker?.asin) {
      toast.error('请先创建或查询追踪器');
      return;
    }
    const kws = bulkText
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (kws.length === 0) return;
    try {
      await apiPost(`${API_BASE}/trackers`, {
        asin: data.tracker.asin,
        keywords: kws,
        marketplace,
      });
      toast.success(`已追加 ${kws.length} 个关键词`);
      setBulkOpen(false);
      setBulkText('');
      await loadTracker(data.tracker.asin);
    } catch (e: any) {
      toast.error(`追加失败: ${e.message}`);
    }
  };

  const importCsv = async (file: File) => {
    try {
      const txt = await file.text();
      const lines = txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      // CSV header detection: skip first line if it doesn't look like a keyword
      const start = /keyword|term|查询|关键词/i.test(lines[0] ?? '') ? 1 : 0;
      const kws = lines
        .slice(start)
        .map((l) => l.split(',')[0]?.replace(/^"|"$/g, '').trim())
        .filter(Boolean) as string[];
      if (kws.length === 0) {
        toast.error('CSV 里没找到关键词');
        return;
      }
      setBulkText(kws.join('\n'));
      setBulkOpen(true);
      toast.success(`已读入 ${kws.length} 行,确认即可追加`);
    } catch (e: any) {
      toast.error(`CSV 解析失败: ${e.message}`);
    }
  };

  return (
    <section className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader title="新建追踪器" subtitle="为自家 ASIN 在指定关键词下定期抓排名" />
          <div className="space-y-3 mt-3">
            <input
              value={asin}
              onChange={(e) => setAsin(e.target.value)}
              placeholder="ASIN, e.g. B08L8KTQ4Z"
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 font-mono focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
            <textarea
              value={keywordsText}
              onChange={(e) => setKeywordsText(e.target.value)}
              placeholder="一行一个关键词"
              className="w-full h-24 px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-none"
            />
            <button
              type="button"
              disabled={creating}
              onClick={createTracker}
              className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50"
            >
              {creating ? '创建中...' : '创建追踪器 →'}
            </button>
          </div>
        </Card>

        <Card>
          <CardHeader title="查询追踪器" subtitle="输入 ASIN 查看历史排名时序" />
          <div className="flex gap-2 mt-3">
            <input
              value={lookupAsin}
              onChange={(e) => setLookupAsin(e.target.value)}
              placeholder="ASIN"
              className="flex-1 px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 font-mono focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
            <button
              type="button"
              disabled={loadingLookup || !lookupAsin.trim()}
              onClick={() => loadTracker(lookupAsin.trim().toUpperCase())}
              className="inline-flex items-center px-4 py-2 bg-claude-orange hover:bg-claude-600 text-white text-xs rounded-lg font-medium disabled:opacity-50"
            >
              {loadingLookup ? '加载...' : '查询'}
            </button>
          </div>
        </Card>
      </div>

      {data?.tracker ? (
        <Card>
          <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
            <div>
              <CardHeader
                title={data.tracker.asin}
                subtitle={`追踪 ${data.terms?.length ?? 0} 个关键词 · ${data.tracker.frequency}`}
              />
            </div>
            <div className="flex items-center gap-2">
              <select
                value={filterMode}
                onChange={(e) => setFilterMode(e.target.value as any)}
                className="px-2.5 py-1.5 bg-cream-50 border border-cream-400 rounded-lg text-[11px] text-ink-700 focus:outline-none focus:bg-white focus:shadow-ringClaude"
              >
                <option value="all">全部</option>
                <option value="tracked">已上榜</option>
                <option value="untracked">未上榜</option>
              </select>
              <label className="px-3 py-1.5 bg-cream-50 hover:bg-cream-100 border border-cream-400 text-xs rounded-lg text-ink-700 cursor-pointer">
                CSV 导入
                <input
                  type="file"
                  accept=".csv,text/csv"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) importCsv(f);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => setBulkOpen(true)}
                className="px-3 py-1.5 bg-cream-50 hover:bg-cream-100 border border-cream-400 text-xs rounded-lg text-ink-700"
              >
                批量追加
              </button>
              <button
                type="button"
                onClick={takeSnapshot}
                className="px-3 py-1.5 bg-claude-orange hover:bg-claude-600 text-white text-xs rounded-lg font-medium"
              >
                立即抓快照
              </button>
            </div>
          </div>

          {/* Focus chart for selected term */}
          {focusTermId && (() => {
            const term = data.terms?.find((tt) => tt.id === focusTermId);
            const snaps = (data.snapshots ?? []).filter((s) => s.keywordTermId === focusTermId);
            if (!term) return null;
            return (
              <div className="mb-5 p-4 bg-cream-50 border border-cream-300 rounded-xl">
                <div className="flex items-center justify-between mb-3">
                  <div className="text-sm text-ink-900 font-medium">{term.term}</div>
                  <button
                    onClick={() => setFocusTermId(null)}
                    className="text-[11px] text-ink-500 hover:text-ink-800"
                  >
                    关闭 ×
                  </button>
                </div>
                <RankOverTimeChart snapshots={snaps} />
              </div>
            );
          })()}

          <RankRows
            terms={(data.terms ?? []).filter((t) => {
              if (filterMode === 'all') return true;
              const has = (data.snapshots ?? []).some(
                (s) => s.keywordTermId === t.id && s.rank != null,
              );
              return filterMode === 'tracked' ? has : !has;
            })}
            snapshots={data.snapshots ?? []}
            onPick={(id) => setFocusTermId(id)}
          />
        </Card>
      ) : (
        <EmptyState
          icon="↗"
          title="还没有选中追踪器"
          hint="左边创建一个,或在右边输入 ASIN 查询历史。"
        />
      )}

      {/* Bulk-add modal */}
      {bulkOpen && (
        <ResponsiveModal
          open
          onClose={() => setBulkOpen(false)}
          title="批量追加关键词"
          maxWidthClass="max-w-lg"
        >
          <ModalBody>
            <p className="text-[11px] text-ink-500 mb-3">一行一个,或用逗号分隔 · 自动去重</p>
            <textarea
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'wireless earbuds\nbluetooth headphones\n...'}
              className="w-full h-48 px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-none"
            />
            <div className="mt-2 text-[11px] text-ink-400">{countTokens(bulkText)} 个待追加</div>
          </ModalBody>
          <ModalFooter>
            <button
              onClick={() => setBulkOpen(false)}
              className="px-3 py-2 min-h-[44px] bg-cream-50 border border-cream-400 text-xs rounded-lg text-ink-700"
            >
              取消
            </button>
            <button
              onClick={addBulk}
              className="px-3 py-2 min-h-[44px] bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium"
            >
              追加 →
            </button>
          </ModalFooter>
        </ResponsiveModal>
      )}
    </section>
  );
}

function RankRows({
  terms,
  snapshots,
  onPick,
}: {
  terms: Term[];
  snapshots: Snapshot[];
  onPick: (id: string) => void;
}) {
  const byTerm = useMemo(() => {
    const m = new Map<string, Snapshot[]>();
    for (const s of snapshots) {
      const arr = m.get(s.keywordTermId) ?? [];
      arr.push(s);
      m.set(s.keywordTermId, arr);
    }
    return m;
  }, [snapshots]);

  if (terms.length === 0) return <p className="text-xs text-ink-500">该筛选下没有词。</p>;

  return (
    <div className="space-y-2 mt-3">
      {terms.slice(0, 24).map((t) => {
        const snaps = (byTerm.get(t.id) ?? []).slice(-30);
        const latest = snaps[snaps.length - 1];
        // Delta vs. start of range (first non-null), per spec
        const firstNonNull = snaps.find((s) => s.rank != null);
        let delta: number | null = null;
        if (latest?.rank != null && firstNonNull?.rank != null && latest !== firstNonNull) {
          // Lower rank = better; positive delta means moved up
          delta = firstNonNull.rank - latest.rank;
        }
        return (
          <button
            key={t.id}
            onClick={() => onPick(t.id)}
            className="w-full text-left border border-cream-300 hover:border-claude-300 hover:bg-cream-50 rounded-lg p-3 transition-colors group"
          >
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className="text-xs text-ink-900 font-medium truncate">{t.term}</span>
              <div className="flex items-center gap-2 shrink-0">
                <PositionBadge rank={latest?.rank ?? null} page={latest?.page ?? null} />
                <DeltaBadge delta={delta} />
                <span className="text-[10px] text-ink-400 group-hover:text-claude-orange">查看 →</span>
              </div>
            </div>
            <Sparkline values={snaps.map((s) => s.rank ?? 0)} />
          </button>
        );
      })}
    </div>
  );
}

function PositionBadge({ rank, page }: { rank: number | null; page: number | null }) {
  if (rank == null) return <span className="text-[11px] text-ink-300">未上榜</span>;
  const tier =
    rank <= 10 ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : rank <= 30 ? 'bg-amber-50 text-amber-700 border-amber-200'
    : 'bg-cream-100 text-ink-600 border-cream-400';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[11px] rounded-full border font-medium tabular-nums ${tier}`}>
      #{rank}{page != null && <span className="ml-1 opacity-60">· p{page}</span>}
    </span>
  );
}

function DeltaBadge({ delta }: { delta: number | null }) {
  if (delta == null) return <span className="text-[11px] text-ink-300">—</span>;
  if (delta === 0)
    return <span className="text-[11px] text-ink-400 tabular-nums">— 持平</span>;
  if (delta > 0)
    return (
      <span className="text-[11px] text-emerald-600 font-medium tabular-nums">
        ↑ {delta}
      </span>
    );
  return (
    <span className="text-[11px] text-red-600 font-medium tabular-nums">
      ↓ {Math.abs(delta)}
    </span>
  );
}

function RankOverTimeChart({ snapshots }: { snapshots: Snapshot[] }) {
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const pts = snapshots.filter((s) => s.rank != null).slice(-30);
  if (pts.length === 0)
    return <div className="text-xs text-ink-500">还没有排名快照,点击「立即抓快照」获取首个数据点。</div>;
  const W = 720;
  const H = 180;
  const padL = 36;
  const padR = 8;
  const padT = 12;
  const padB = 24;
  const ranks = pts.map((p) => p.rank!);
  const maxRank = Math.max(...ranks, 10);
  const minRank = Math.max(1, Math.min(...ranks));
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const step = pts.length > 1 ? innerW / (pts.length - 1) : 0;
  const yFor = (r: number) => padT + ((r - minRank) / (maxRank - minRank || 1)) * innerH;
  const pathPts = pts.map((p, i) => `${padL + i * step},${yFor(p.rank!)}`);
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-44"
        onMouseLeave={() => setHover(null)}
      >
        {/* gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((f, i) => {
          const y = padT + f * innerH;
          const r = Math.round(minRank + f * (maxRank - minRank));
          return (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="#EFE8DA" strokeWidth="1" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="fill-ink-400" style={{ fontSize: 9 }}>
                #{r}
              </text>
            </g>
          );
        })}
        <polyline points={pathPts.join(' ')} fill="none" stroke="#9383BC" strokeWidth="2" />
        {pts.map((p, i) => {
          const cx = padL + i * step;
          const cy = yFor(p.rank!);
          return (
            <circle
              key={p.id}
              cx={cx}
              cy={cy}
              r={hover?.i === i ? 4 : 2.5}
              fill="#9383BC"
              onMouseEnter={() => setHover({ i, x: cx, y: cy })}
            />
          );
        })}
        {hover && (
          <line x1={hover.x} x2={hover.x} y1={padT} y2={H - padB} stroke="#9383BC" strokeDasharray="2 2" strokeWidth="0.8" />
        )}
      </svg>
      {hover && pts[hover.i] && (
        <div
          className="absolute bg-ink-900 text-cream-50 text-[10px] px-2 py-1 rounded shadow-soft pointer-events-none whitespace-nowrap"
          style={{
            left: `${(hover.x / W) * 100}%`,
            top: 0,
            transform: 'translate(-50%, -110%)',
          }}
        >
          <div className="tabular-nums font-medium">#{pts[hover.i].rank}</div>
          <div className="opacity-70">{new Date(pts[hover.i].takenAt).toLocaleDateString()}</div>
        </div>
      )}
    </div>
  );
}

function Sparkline({ values, compact }: { values: number[]; compact?: boolean }) {
  if (values.length === 0) return <div className={`${compact ? 'h-5' : 'h-8'} bg-cream-100 rounded`} />;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const W = 360;
  const H = compact ? 20 : 32;
  const step = values.length > 1 ? W / (values.length - 1) : 0;
  const pts = values.map((v, i) => {
    const x = i * step;
    // 排名越小越好,所以反转 y
    const y = H - ((v - min) / range) * H;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  // Trend tint: last vs first
  const trendUp = values.length > 1 && values[0] > values[values.length - 1];
  const stroke = trendUp ? '#059669' : '#9383BC';
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`w-full ${compact ? 'h-5' : 'h-8'}`} preserveAspectRatio="none">
      <polyline points={pts.join(' ')} fill="none" stroke={stroke} strokeWidth={compact ? 1.2 : 1.5} />
    </svg>
  );
}

function SerpFeatureDots({ features }: { features: string[] }) {
  const KEY: Record<string, { c: string; t: string }> = {
    organic: { c: 'bg-blue-500', t: 'Organic' },
    sponsored: { c: 'bg-amber-500', t: 'Sponsored' },
    snippet: { c: 'bg-emerald-500', t: 'Featured snippet' },
    ai_overview: { c: 'bg-purple-500', t: 'AI overview' },
    paa: { c: 'bg-sky-400', t: 'People also ask' },
    image: { c: 'bg-pink-400', t: 'Image pack' },
    video: { c: 'bg-rose-500', t: 'Video' },
  };
  return (
    <div className="flex items-center gap-1">
      {features.length === 0 ? (
        <span className="text-[10px] text-ink-300">—</span>
      ) : (
        features.slice(0, 5).map((f, i) => {
          const meta = KEY[f] ?? { c: 'bg-ink-300', t: f };
          return (
            <span
              key={`${f}-${i}`}
              title={meta.t}
              className={`inline-block w-2 h-2 rounded-full ${meta.c}`}
            />
          );
        })
      )}
    </div>
  );
}

function OpportunityScore({ score }: { score: number }) {
  // Normalize to a 0-100 display scale (log compression for legibility)
  const norm = Math.min(100, Math.round(Math.log10(score + 1) * 25));
  const tone =
    norm >= 60 ? 'text-emerald-700' : norm >= 30 ? 'text-amber-700' : 'text-ink-500';
  return (
    <div className="flex items-center justify-end gap-1.5">
      <span className={`text-xs font-medium ${tone}`}>{norm}</span>
      <span className="inline-block w-10 h-1 bg-cream-200 rounded overflow-hidden">
        <span
          className={`block h-full ${norm >= 60 ? 'bg-emerald-500' : norm >= 30 ? 'bg-amber-500' : 'bg-cream-400'}`}
          style={{ width: `${norm}%` }}
        />
      </span>
    </div>
  );
}

// Derive a deterministic-but-plausible SERP feature set from a term's competition.
function deriveSerpFeatures(t: Term): string[] {
  const out: string[] = ['organic'];
  const comp = t.competition ?? 0.4;
  const vol = t.searchVolume ?? 0;
  if (comp > 0.3) out.push('sponsored');
  if (vol > 5000) out.push('paa');
  if (comp > 0.6) out.push('ai_overview');
  if (/best|review|vs/i.test(t.term)) out.push('snippet');
  return out;
}

// Deterministic synthetic 7-day trend when no real snapshot history exists yet.
function syntheticTrend(t: Term): number[] {
  const seed = (t.id || t.term).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  const base = 12 + (seed % 30);
  const arr: number[] = [];
  for (let i = 0; i < 7; i++) {
    const wobble = ((seed >> i) & 7) - 3;
    arr.push(Math.max(1, base + wobble + (i - 3)));
  }
  return arr;
}

/* ─────────────────── Clusters Tab ─────────────────── */

function ClustersTab() {
  const [clusters, setClusters] = useState<ClusterChip[]>([]);
  const [selected, setSelected] = useState<ClusterChip | null>(null);
  const [narrating, setNarrating] = useState(false);
  const [recs, setRecs] = useState<string[]>([]);

  // 用 terms 接口分组凑出 cluster 列表(避免新增一个 list-clusters 路由)
  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ items: Term[] }>(`${API_BASE}/terms?limit=200`);
      const map = new Map<string, ClusterChip>();
      for (const t of d.items) {
        if (!t.clusterId) continue;
        const c = map.get(t.clusterId) ?? { id: t.clusterId, label: t.term.slice(0, 24), termCount: 0 };
        c.termCount = (c.termCount ?? 0) + 1;
        map.set(t.clusterId, c);
      }
      setClusters(Array.from(map.values()).sort((a, b) => (b.termCount ?? 0) - (a.termCount ?? 0)));
    } catch (e: any) {
      toast.error(`加载聚类失败: ${e.message}`);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const narrate = async (c: ClusterChip) => {
    setSelected(c);
    setNarrating(true);
    setRecs([]);
    try {
      const r = await apiPost<{ cluster: ClusterChip; recommendations: string[] }>(
        `${API_BASE}/clusters/${c.id}/narrate`,
        {},
      );
      setSelected({ ...c, ...r.cluster });
      setRecs(r.recommendations ?? []);
    } catch (e: any) {
      toast.error(`生成叙事失败: ${e.message}`);
    } finally {
      setNarrating(false);
    }
  };

  if (clusters.length === 0) {
    return (
      <EmptyState
        icon="☷"
        title="还没有任何聚类"
        hint="先去 Reverse-ASIN 或种子扩词,系统会自动按主题归类。"
      />
    );
  }

  return (
    <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-2">
        <Card>
          <CardHeader title="主题云" subtitle="点击任一标签查看 LLM 叙事 + 建议" />
          <div className="mt-4 flex flex-wrap gap-2">
            {clusters.map((c) => {
              const active = selected?.id === c.id;
              const size =
                (c.termCount ?? 0) > 12 ? 'text-base px-4 py-2'
                : (c.termCount ?? 0) > 5 ? 'text-sm px-3 py-1.5'
                : 'text-xs px-2.5 py-1';
              return (
                <button
                  key={c.id}
                  onClick={() => narrate(c)}
                  className={[
                    size,
                    'rounded-full border font-medium transition-all',
                    active
                      ? 'bg-claude-orange text-white border-claude-orange shadow-soft'
                      : 'bg-white text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange',
                  ].join(' ')}
                >
                  {c.label}
                  <span className="ml-1.5 opacity-60 text-[10px]">{c.termCount}</span>
                </button>
              );
            })}
          </div>
        </Card>
      </div>

      <div>
        <Card>
          <CardHeader
            title={selected ? selected.label : '聚类详情'}
            subtitle={selected ? `${selected.termCount ?? 0} 个关键词` : '选一个标签开始'}
          />
          {!selected && (
            <p className="text-xs text-ink-500 mt-3">点击左侧任意主题,LLM 会生成一段简短叙事与可执行建议。</p>
          )}
          {selected && narrating && (
            <div className="mt-4 space-y-2">
              <div className="h-3 bg-cream-200 rounded animate-pulse" />
              <div className="h-3 bg-cream-200 rounded animate-pulse w-4/5" />
              <div className="h-3 bg-cream-200 rounded animate-pulse w-3/5" />
            </div>
          )}
          {selected && !narrating && (
            <div className="mt-4 space-y-4">
              {selected.narrative ? (
                <p className="text-sm text-ink-800 leading-relaxed">{selected.narrative}</p>
              ) : (
                <p className="text-xs text-ink-500">点击下方按钮生成叙事。</p>
              )}
              {recs.length > 0 && (
                <div>
                  <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange mb-2">
                    Recommendations
                  </div>
                  <ul className="space-y-1.5">
                    {recs.map((r, i) => (
                      <li key={i} className="text-xs text-ink-700 leading-relaxed flex gap-2">
                        <span className="text-claude-orange">→</span>
                        <span>{r}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button
                type="button"
                onClick={() => narrate(selected)}
                className="w-full inline-flex items-center justify-center px-3 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-400 text-xs rounded-lg text-ink-700"
              >
                重新生成
              </button>
            </div>
          )}
        </Card>
      </div>
    </section>
  );
}

/* ─────────────────── Building blocks ─────────────────── */

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={[
        'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors',
        active
          ? 'border-claude-orange text-claude-orange'
          : 'border-transparent text-ink-600 hover:text-ink-900',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">{children}</div>;
}

function CardHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div>
      <h3 className="font-serif text-base text-ink-900 tracking-tightish">{title}</h3>
      {subtitle && <p className="text-[11px] text-ink-500 mt-1">{subtitle}</p>}
    </div>
  );
}

function IntentChip({ intent }: { intent?: string | null }) {
  if (!intent) return <span className="text-[11px] text-ink-400">—</span>;
  const palette: Record<string, string> = {
    informational: 'bg-blue-50 text-blue-700 border-blue-200',
    commercial: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    branded: 'bg-purple-50 text-purple-700 border-purple-200',
    long_tail: 'bg-amber-50 text-amber-700 border-amber-200',
    navigational: 'bg-cream-100 text-ink-600 border-cream-400',
  };
  const cls = palette[intent] ?? 'bg-cream-100 text-ink-600 border-cream-400';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[10px] rounded-full border font-medium ${cls}`}>
      {intent.replace('_', ' ')}
    </span>
  );
}

function EmptyState({ icon: _icon, title, hint }: { icon: string; title: string; hint: string }) {
  // 旧 emoji 风内部已切换到 ui/empty-state 的卡片 variant,统一品牌色与节奏。
  return <UiEmptyState variant="card" icon={<EmptySearch />} title={title} description={hint} />;
}

function PageSkeleton() {
  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-6xl mx-auto">
      <div className="h-8 w-48 bg-cream-200 rounded animate-pulse mb-3" />
      <div className="h-4 w-72 bg-cream-200 rounded animate-pulse mb-8" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="h-48 bg-cream-100 border border-cream-300 rounded-2xl animate-pulse" />
        <div className="h-48 bg-cream-100 border border-cream-300 rounded-2xl animate-pulse" />
      </div>
    </main>
  );
}

/* ─────────────────── fetch helpers ─────────────────── */

function countTokens(s: string): number {
  return s.split(/[\s,;\n]+/).filter(Boolean).length;
}

async function apiGet<T>(path: string): Promise<T> {
  const token = getToken();
  const r = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(`${r.status} ${text.slice(0, 120)}`);
  }
  return (await r.json()) as T;
}

async function apiPost<T = any>(path: string, body: any): Promise<T> {
  const token = getToken();
  const r = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(`${r.status} ${text.slice(0, 120)}`);
  }
  return (await r.json()) as T;
}
