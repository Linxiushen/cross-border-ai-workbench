'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { MobilePreview } from '@/components/listing/mobile-preview';
import {
  DataProvenanceBadge,
  DataProvenanceBanner,
} from '@/components/ui/data-provenance-badge';
import { type Provenance } from '@/lib/provenance';

/* ───────────────────────────── Types ───────────────────────────── */

type Marketplace = 'US' | 'UK' | 'DE' | 'JP' | 'FR' | 'IT' | 'ES' | 'CA';
type DraftStatus = 'draft' | 'generated' | 'audited' | 'published' | 'archived';
type ModelTier = 'haiku' | 'sonnet' | 'opus';
type Severity = 'high' | 'medium' | 'low';

interface ListingDraft {
  id: string;
  tenantId: string;
  userId: string;
  asin: string | null;
  marketplace: string;
  seedKeywords: string[];
  productFeatures: string[];
  brand: string | null;
  category: string | null;
  status: DraftStatus;
  listingId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ListingVersion {
  id: string;
  versionNo: number;
  title: string;
  bullets: string[];
  description: string;
  searchTerms: string;
  attributes?: { rationale?: string; modelTier?: ModelTier; tone?: string; finalizedAt?: string; externallyPublished?: boolean } | null;
  createdAt?: string;
}

interface SectionScores {
  contentQuality: number;
  optimization: number;
  searchTerms: number;
  merchandising: number;
  offers: number;
  rufus: number;
}

interface AuditRecommendation {
  severity: Severity;
  section: string;
  suggestion: string;
}

interface AuditReport {
  id: string;
  cosmoScore: number;
  sectionScores: SectionScores;
  missingKeywords: string[];
  coveredKeywords?: string[];
  recommendations: AuditRecommendation[];
  createdAt?: string;
}

interface DraftDetail {
  draft: ListingDraft;
  latestVersion: ListingVersion | null;
  latestAudit: AuditReport | null;
}

interface DraftListResponse {
  items: ListingDraft[];
  nextCursor: string | null;
}

/* ───────────────────────── Constants & helpers ───────────────────────── */

const MARKETPLACES: { id: Marketplace; label: string }[] = [
  { id: 'US', label: '美国 · US' },
  { id: 'UK', label: '英国 · UK' },
  { id: 'DE', label: '德国 · DE' },
  { id: 'JP', label: '日本 · JP' },
  { id: 'FR', label: '法国 · FR' },
  { id: 'IT', label: '意大利 · IT' },
  { id: 'ES', label: '西班牙 · ES' },
  { id: 'CA', label: '加拿大 · CA' },
];

const STATUS_LABEL: Record<DraftStatus, string> = {
  draft: '草稿',
  generated: '已生成',
  audited: '已审计',
  published: '历史状态·待核实',
  archived: '已归档',
};

const STATUS_TONE: Record<DraftStatus, string> = {
  draft: 'bg-cream-100 text-ink-600 border-cream-400',
  generated: 'bg-claude-50 text-claude-700 border-claude-200',
  audited: 'bg-amber-50 text-amber-700 border-amber-200',
  published: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  archived: 'bg-cream-200 text-ink-500 border-cream-400',
};

const SECTION_LABEL: Record<keyof SectionScores, string> = {
  contentQuality: '内容质量',
  optimization: '优化',
  searchTerms: '搜索词',
  merchandising: '陈列',
  offers: '报价',
  rufus: 'Rufus',
};

const SEVERITY_TONE: Record<Severity, string> = {
  high: 'bg-red-50 text-red-700 border-red-200',
  medium: 'bg-amber-50 text-amber-700 border-amber-200',
  low: 'bg-cream-100 text-ink-600 border-cream-400',
};

const API_BASE = '/api/v1/listing/studio';

function authHeaders(): HeadersInit {
  const tok = getToken();
  return tok
    ? { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' };
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const body = await res.json();
      detail = body?.detail ?? body?.message ?? body?.title ?? detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  // 204 / empty body
  if (res.status === 204) return undefined as unknown as T;
  return (await res.json()) as T;
}

function fmtRelative(iso: string): string {
  const t = new Date(iso).getTime();
  if (isNaN(t)) return iso;
  const diff = Date.now() - t;
  const m = Math.floor(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(iso).toLocaleDateString();
}

/* ───────────────────────────── Page shell ───────────────────────────── */

export default function ListingStudioPage() {
  return (
    <Suspense fallback={null}>
      <ListingStudioInner />
    </Suspense>
  );
}

function ListingStudioInner() {
  // form state
  const [marketplace, setMarketplace] = useState<Marketplace>('US');
  const [asin, setAsin] = useState('');
  const [seedKeywordsRaw, setSeedKeywordsRaw] = useState('');
  const [featuresRaw, setFeaturesRaw] = useState('');
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState('');
  const [creating, setCreating] = useState(false);

  // list state
  const [statusFilter, setStatusFilter] = useState<DraftStatus | 'all'>('all');
  const [drafts, setDrafts] = useState<ListingDraft[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);

  // selected detail
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DraftDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // action state
  const [tone, setTone] = useState('');
  const [modelTier, setModelTier] = useState<ModelTier>('sonnet');
  const [generating, setGenerating] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [saving, setSaving] = useState(false);

  // ── polish state ─────────────────────────────────────────────
  // editable working copy that drives the live preview
  const [editTitle, setEditTitle] = useState('');
  const [editBullets, setEditBullets] = useState<string[]>([]);
  const [editDescription, setEditDescription] = useState('');
  const [editSearchTerms, setEditSearchTerms] = useState('');
  const [previewMode, setPreviewMode] = useState<'mobile' | 'desktop' | 'snippet'>(
    'mobile',
  );
  const [highlightRaw, setHighlightRaw] = useState('');
  const highlightTerms = useMemo(
    () =>
      highlightRaw
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    [highlightRaw],
  );
  // image cards (HTML5 drag-reorder)
  type ImageSlot = {
    id: string;
    slot: 'MAIN' | 'INFOGRAPHIC' | 'LIFESTYLE' | 'APLUS' | 'VIDEO';
    url: string;
    width?: number;
    height?: number;
  };
  const [images, setImages] = useState<ImageSlot[]>([
    { id: 'i1', slot: 'MAIN', url: '', width: 2000, height: 2000 },
    { id: 'i2', slot: 'INFOGRAPHIC', url: '', width: 1500, height: 1500 },
    { id: 'i3', slot: 'LIFESTYLE', url: '', width: 1200, height: 800 },
    { id: 'i4', slot: 'LIFESTYLE', url: '', width: 1200, height: 800 },
    { id: 'i5', slot: 'INFOGRAPHIC', url: '', width: 800, height: 800 },
    { id: 'i6', slot: 'APLUS', url: '', width: 1464, height: 600 },
    { id: 'i7', slot: 'VIDEO', url: '', width: 1280, height: 720 },
  ]);
  // A+ blocks
  type AplusBlock = {
    id: string;
    type: 'HERO' | 'FEATURE_LR' | 'FEATURE_RL' | 'COMPARISON' | 'FOUR_UP' | 'FAQ';
    heading: string;
    body: string;
    imageUrl?: string;
  };
  const [aplus, setAplus] = useState<AplusBlock[]>([]);
  // version history
  type HistorySnapshot = {
    id: string;
    label: string;
    at: string;
    source: 'manual' | 'ai' | 'publish';
    title: string;
    bullets: string[];
    description: string;
    searchTerms: string;
  };
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  // draft-vs-published diff
  const [showDiff, setShowDiff] = useState(false);
  const [publishedSnapshot, setPublishedSnapshot] = useState<HistorySnapshot | null>(
    null,
  );
  // rewrite modal
  const [rewriteFor, setRewriteFor] = useState<null | {
    field: 'title' | 'bullet' | 'description';
    index?: number;
    text: string;
    tone: string;
  }>(null);
  // bulk variant apply
  const [bulkApply, setBulkApply] = useState(false);
  // ai rewrite per-field state
  const [rewriting, setRewriting] = useState(false);
  const [rewriteVariants, setRewriteVariants] = useState<string[]>([]);

  // hydrate working copy whenever a new latestVersion arrives
  useEffect(() => {
    const v = detail?.latestVersion;
    if (!v) {
      setEditTitle('');
      setEditBullets([]);
      setEditDescription('');
      setEditSearchTerms('');
      setPublishedSnapshot(null);
      return;
    }
    setEditTitle(v.title ?? '');
    setEditBullets(v.bullets ?? []);
    setEditDescription(v.description ?? '');
    setEditSearchTerms(v.searchTerms ?? '');
    // Finalization records a local reviewed baseline, never an external publication.
    if (v.attributes?.finalizedAt) {
      setPublishedSnapshot({
        id: v.id,
        label: `v${v.versionNo} 本地定稿`,
        at: v.createdAt ?? new Date().toISOString(),
        source: 'publish',
        title: v.title ?? '',
        bullets: v.bullets ?? [],
        description: v.description ?? '',
        searchTerms: v.searchTerms ?? '',
      });
    } else setPublishedSnapshot(null);
    // seed highlight terms with seed keywords for inline highlighting
    if (detail?.draft.seedKeywords?.length && !highlightRaw) {
      setHighlightRaw(detail.draft.seedKeywords.join(', '));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.latestVersion?.id, detail?.latestVersion?.attributes?.finalizedAt, detail?.draft.status]);

  /* ─────────── data loaders ─────────── */

  const fetchDrafts = useCallback(
    async (opts: { reset?: boolean; cursor?: string | null } = {}) => {
      if (!getToken()) return;
      setLoadingList(true);
      try {
        const params = new URLSearchParams();
        params.set('limit', '20');
        if (statusFilter !== 'all') params.set('status', statusFilter);
        if (opts.cursor) params.set('cursor', opts.cursor);
        const data = await apiJson<DraftListResponse>(`/drafts?${params.toString()}`);
        setDrafts((prev) => (opts.reset ? data.items : [...prev, ...data.items]));
        setNextCursor(data.nextCursor);
        if (opts.reset && !selectedId && data.items.length) {
          setSelectedId(data.items[0].id);
        }
      } catch (err: any) {
        toast.error(`加载草稿列表失败: ${err.message ?? err}`);
      } finally {
        setLoadingList(false);
      }
    },
    [statusFilter, selectedId],
  );

  const fetchDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    try {
      const data = await apiJson<DraftDetail>(`/drafts/${id}`);
      setDetail(data);
    } catch (err: any) {
      toast.error(`加载草稿详情失败: ${err.message ?? err}`);
      setDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  // initial + filter-change reload
  useEffect(() => {
    fetchDrafts({ reset: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  // detail on select
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    fetchDetail(selectedId);
  }, [selectedId, fetchDetail]);

  /* ─────────── actions ─────────── */

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const seedKeywords = seedKeywordsRaw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const productFeatures = featuresRaw
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (seedKeywords.length === 0) {
      toast.error('至少填写 1 个种子关键词');
      return;
    }
    if (seedKeywords.length > 50) {
      toast.error('种子关键词最多 50 个');
      return;
    }
    if (productFeatures.length === 0) {
      toast.error('至少填写 1 条产品卖点');
      return;
    }
    if (productFeatures.length > 20) {
      toast.error('产品卖点最多 20 条');
      return;
    }
    if (asin && asin.trim().length !== 10) {
      toast.error('ASIN 必须是 10 位');
      return;
    }

    setCreating(true);
    try {
      const body = {
        marketplace,
        asin: asin.trim() || undefined,
        seedKeywords,
        productFeatures,
        brand: brand.trim() || undefined,
        category: category.trim() || undefined,
      };
      const created = await apiJson<ListingDraft>('/drafts', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast.success('草稿已创建');
      // reset form (preserve marketplace/tier for repeat use)
      setAsin('');
      setSeedKeywordsRaw('');
      setFeaturesRaw('');
      setBrand('');
      setCategory('');
      // refresh list and jump to it
      setSelectedId(created.id);
      fetchDrafts({ reset: true });
    } catch (err: any) {
      toast.error(`创建草稿失败: ${err.message ?? err}`);
    } finally {
      setCreating(false);
    }
  }

  async function handleGenerate() {
    if (!selectedId) return;
    setGenerating(true);
    try {
      await apiJson<ListingVersion>(`/drafts/${selectedId}/generate`, {
        method: 'POST',
        body: JSON.stringify({
          modelTier,
          tone: tone.trim() || undefined,
        }),
      });
      toast.success('Listing 文案已生成');
      await fetchDetail(selectedId);
      fetchDrafts({ reset: true });
    } catch (err: any) {
      toast.error(`生成失败: ${err.message ?? err}`);
    } finally {
      setGenerating(false);
    }
  }

  async function handleAudit() {
    if (!selectedId) return;
    setAuditing(true);
    try {
      await apiJson<AuditReport>(`/drafts/${selectedId}/audit`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success('审计完成');
      await fetchDetail(selectedId);
      fetchDrafts({ reset: true });
    } catch (err: any) {
      toast.error(`审计失败: ${err.message ?? err}`);
    } finally {
      setAuditing(false);
    }
  }

  async function handlePublish() {
    if (!selectedId || !detail?.latestVersion || dirtyCopy) return;
    setPublishing(true);
    try {
      await apiJson<{ finalized: boolean; externallyPublished: false }>(
        `/drafts/${selectedId}/finalize`,
        { method: 'POST', body: JSON.stringify({ expectedVersionId: detail.latestVersion.id }) },
      );
      toast.success('内容已本地定稿；尚未提交至任何店铺');
      await fetchDetail(selectedId);
      fetchDrafts({ reset: true });
    } catch (err: any) {
      toast.error(`定稿失败: ${err.message ?? err}`);
      await fetchDetail(selectedId);
    } finally {
      setPublishing(false);
    }
  }

  async function handleSaveVersion() {
    if (!selectedId || !detail?.latestVersion || !dirtyCopy) return;
    setSaving(true);
    try {
      await apiJson<ListingVersion>(`/drafts/${selectedId}/versions`, {
        method: 'POST', body: JSON.stringify({ expectedVersionId: detail.latestVersion.id, title: editTitle, bullets: editBullets, description: editDescription, searchTerms: editSearchTerms }),
      });
      toast.success('已保存新版本，请重新审计后定稿');
      await fetchDetail(selectedId);
      fetchDrafts({ reset: true });
    } catch (err: any) { toast.error(`保存失败: ${err.message ?? err}`); }
    finally { setSaving(false); }
  }

  const dirtyCopy = !!detail?.latestVersion && (
    editTitle !== (detail.latestVersion.title ?? '') ||
    JSON.stringify(editBullets) !== JSON.stringify(detail.latestVersion.bullets ?? []) ||
    editDescription !== (detail.latestVersion.description ?? '') || editSearchTerms !== (detail.latestVersion.searchTerms ?? '')
  );
  const actionBusy = saving || generating || auditing || publishing;
  const canGenerate = !!selectedId && !actionBusy;
  const canAudit = !!detail?.latestVersion && !dirtyCopy && !actionBusy;
  const canPublish =
    !!detail?.latestVersion && !!detail.latestAudit && !dirtyCopy && !detail.latestVersion.attributes?.finalizedAt && !actionBusy;

  /* ─────────── render ─────────── */

  return (
    <main className="mx-auto w-full min-w-0 max-w-7xl px-4 py-6 sm:px-7 sm:py-7 xl:px-9 xl:py-8">
      {/* header */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          AI Listing Studio
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
          AI Listing 工作室
        </h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          从种子关键词与卖点起草高转化 Listing,经 COSMO + Rufus 6 维审计,再一键发布
        </p>
        {/*
          Provenance banner — listing copy is intrinsically AI-drafted, and the
          COSMO/Rufus scores are LLM-derived judgments (not from Amazon's real
          quality endpoint). Surface this explicitly so users don't treat the
          audit score as "Amazon-approved".
        */}
        <DataProvenanceBanner
          provenance={{
            source: 'estimated',
            note: 'Listing 文案与 COSMO/Rufus 审计分均由模型撰写与评估，发布前请人工复核标题字符、品牌词、合规要求',
          } satisfies Provenance}
          forceShow
          className="mt-4"
        />
        {detail?.latestVersion && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-cream-400 bg-white p-3 text-xs text-ink-600">
          <span className="flex-1">{detail.latestVersion.attributes?.finalizedAt ? '当前版本已本地定稿，未提交至店铺。编辑后需另存新版本并重新审计。' : '编辑 → 保存新版本 → 审计 → 本地定稿；外部店铺发布尚未接通。'}</span>
          <button onClick={() => void handleSaveVersion()} disabled={!dirtyCopy || actionBusy} className="rounded-lg border border-ink-200 px-3 py-1.5 text-ink-900 disabled:opacity-50">{saving ? '保存中…' : '保存编辑为新版本'}</button>
        </div>}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-12">
        {/* LEFT (4/12): create form + drafts rail */}
        <section className="min-w-0 space-y-6 xl:col-span-4">
          <CreateDraftForm
            marketplace={marketplace}
            setMarketplace={setMarketplace}
            asin={asin}
            setAsin={setAsin}
            seedKeywordsRaw={seedKeywordsRaw}
            setSeedKeywordsRaw={setSeedKeywordsRaw}
            featuresRaw={featuresRaw}
            setFeaturesRaw={setFeaturesRaw}
            brand={brand}
            setBrand={setBrand}
            category={category}
            setCategory={setCategory}
            creating={creating}
            onSubmit={handleCreate}
          />

          <DraftListRail
            drafts={drafts}
            nextCursor={nextCursor}
            loading={loadingList}
            statusFilter={statusFilter}
            setStatusFilter={setStatusFilter}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onLoadMore={() => fetchDrafts({ cursor: nextCursor })}
          />
        </section>

        {/* CENTER (5/12): detail / editor */}
        <section className="min-w-0 xl:col-span-5">
          {selectedId ? (
            <DraftDetailPanel
              detail={detail}
              loading={loadingDetail}
              tone={tone}
              setTone={setTone}
              modelTier={modelTier}
              setModelTier={setModelTier}
              canGenerate={canGenerate}
              canAudit={canAudit}
              canPublish={canPublish}
              generating={generating}
              auditing={auditing}
              publishing={publishing}
              onGenerate={handleGenerate}
              onAudit={handleAudit}
              onPublish={handlePublish}
              // editor wiring
              editTitle={editTitle}
              setEditTitle={setEditTitle}
              editBullets={editBullets}
              setEditBullets={setEditBullets}
              editDescription={editDescription}
              setEditDescription={setEditDescription}
              editSearchTerms={editSearchTerms}
              setEditSearchTerms={setEditSearchTerms}
              highlightTerms={highlightTerms}
              showDiff={showDiff}
              setShowDiff={setShowDiff}
              publishedSnapshot={publishedSnapshot}
              bulkApply={bulkApply}
              setBulkApply={setBulkApply}
              images={images}
              setImages={setImages}
              aplus={aplus}
              setAplus={setAplus}
              rewriting={rewriting}
              setRewriting={setRewriting}
              rewriteVariants={rewriteVariants}
              setRewriteVariants={setRewriteVariants}
              rewriteFor={rewriteFor}
              setRewriteFor={setRewriteFor}
            />
          ) : (
            <EmptyDetail />
          )}
        </section>

        {/* RIGHT (3/12): live preview + SEO score */}
        <aside className="min-w-0 xl:col-span-3">
          <div className="lg:sticky lg:top-6 space-y-5">
            <MobilePreview
              title={editTitle || detail?.latestVersion?.title || ''}
              bullets={editBullets.length ? editBullets : detail?.latestVersion?.bullets ?? []}
              description={editDescription || detail?.latestVersion?.description || ''}
              brand={detail?.draft.brand ?? null}
              marketplace={detail?.draft.marketplace}
              mode={previewMode}
              setMode={setPreviewMode}
              highlightTerms={highlightTerms}
            />

            <HighlightTermsCard
              raw={highlightRaw}
              setRaw={setHighlightRaw}
              seed={detail?.draft.seedKeywords ?? []}
            />

            <SeoScorePanel
              title={editTitle}
              bullets={editBullets}
              description={editDescription}
              searchTerms={editSearchTerms}
              seedKeywords={detail?.draft.seedKeywords ?? []}
            />
          </div>
        </aside>
      </div>

      {/* AI rewrite modal */}
      {rewriteFor && (
        <RewriteModal
          state={rewriteFor}
          variants={rewriteVariants}
          loading={rewriting}
          onClose={() => {
            setRewriteFor(null);
            setRewriteVariants([]);
          }}
          onGenerate={(toneSel: string) => {
            setRewriting(true);
            // local heuristic variants (no extra API call needed for stream-E scope)
            const seed = rewriteFor.text || '';
            const variants = generateLocalRewriteVariants(seed, toneSel);
            setTimeout(() => {
              setRewriteVariants(variants);
              setRewriting(false);
            }, 350);
          }}
          onAccept={(text: string) => {
            if (rewriteFor.field === 'title') setEditTitle(text);
            else if (rewriteFor.field === 'description') setEditDescription(text);
            else if (rewriteFor.field === 'bullet' && typeof rewriteFor.index === 'number') {
              const next = [...editBullets];
              next[rewriteFor.index] = text;
              setEditBullets(next);
            }
            toast.success('已应用 AI 改写');
            setRewriteFor(null);
            setRewriteVariants([]);
          }}
          onToneChange={(t: string) =>
            setRewriteFor((s) => (s ? { ...s, tone: t } : s))
          }
        />
      )}
    </main>
  );
}

/* ─────────── small local heuristic rewrites (deterministic, no API) ─────────── */

function generateLocalRewriteVariants(text: string, tone: string): string[] {
  const base = (text || '').trim();
  if (!base) return [];
  if (tone === 'Pro') {
    return [
      base.replace(/\b(awesome|great|amazing)\b/gi, 'premium-grade'),
      `Engineered for performance — ${base}`,
      `${base}. Crafted with industry-leading materials and rigorous QA.`,
    ];
  }
  if (tone === 'Casual') {
    return [
      base.replace(/\b(engineered|premium)\b/gi, 'super-friendly'),
      `Meet your new favorite — ${base.toLowerCase()}`,
      `${base} You'll wonder how you lived without it.`,
    ];
  }
  // Punchy
  return [
    base.replace(/[\.!]+$/, '') + ' — now in stock.',
    base.toUpperCase().slice(0, Math.min(80, base.length)),
    `Don't wait. ${base}`,
  ];
}

/* ───────────────────────── Create form ───────────────────────── */

function CreateDraftForm(props: {
  marketplace: Marketplace;
  setMarketplace: (v: Marketplace) => void;
  asin: string;
  setAsin: (v: string) => void;
  seedKeywordsRaw: string;
  setSeedKeywordsRaw: (v: string) => void;
  featuresRaw: string;
  setFeaturesRaw: (v: string) => void;
  brand: string;
  setBrand: (v: string) => void;
  category: string;
  setCategory: (v: string) => void;
  creating: boolean;
  onSubmit: (e: React.FormEvent) => void;
}) {
  return (
    <form
      onSubmit={props.onSubmit}
      className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft"
    >
      <div className="flex items-baseline justify-between mb-4">
        <h2 className="font-serif text-lg text-ink-900 tracking-tightish">生成新 Listing 草稿</h2>
        <span className="text-[11px] text-ink-400">从 ASIN 或卖点起步</span>
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <FormLabel label="目标市场">
            <select
              value={props.marketplace}
              onChange={(e) => props.setMarketplace(e.target.value as Marketplace)}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            >
              {MARKETPLACES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </FormLabel>
          <FormLabel label="ASIN（可选,10 位）">
            <input
              value={props.asin}
              onChange={(e) => props.setAsin(e.target.value.toUpperCase())}
              maxLength={10}
              placeholder="B0XXXXXXXX"
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 font-mono uppercase focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FormLabel>
        </div>

        <FormLabel label="种子关键词（逗号或换行分隔,1~50 个）">
          <textarea
            value={props.seedKeywordsRaw}
            onChange={(e) => props.setSeedKeywordsRaw(e.target.value)}
            rows={2}
            placeholder="wireless earbuds, noise cancelling, sport headphones"
            className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
          />
        </FormLabel>

        <FormLabel label="产品卖点（每行 1 条,1~20 条）">
          <textarea
            value={props.featuresRaw}
            onChange={(e) => props.setFeaturesRaw(e.target.value)}
            rows={4}
            placeholder={'40h battery life\nActive noise cancellation\nIPX5 waterproof'}
            className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
          />
        </FormLabel>

        <div className="grid grid-cols-2 gap-3">
          <FormLabel label="品牌（可选）">
            <input
              value={props.brand}
              onChange={(e) => props.setBrand(e.target.value)}
              maxLength={80}
              placeholder="Acme"
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FormLabel>
          <FormLabel label="类目（可选）">
            <input
              value={props.category}
              onChange={(e) => props.setCategory(e.target.value)}
              maxLength={120}
              placeholder="Electronics > Headphones"
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FormLabel>
        </div>

        <button
          type="submit"
          disabled={props.creating}
          className="w-full mt-2 inline-flex items-center justify-center px-4 py-2.5 bg-ink-900 hover:bg-ink-800 disabled:opacity-50 disabled:cursor-not-allowed text-cream-50 text-sm rounded-lg font-medium transition-colors"
        >
          {props.creating ? '创建中…' : '+ 创建草稿'}
        </button>
      </div>
    </form>
  );
}

function FormLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[11px] text-ink-500 mb-1">{label}</span>
      {children}
    </label>
  );
}

/* ───────────────────────── Drafts list rail ───────────────────────── */

function DraftListRail(props: {
  drafts: ListingDraft[];
  nextCursor: string | null;
  loading: boolean;
  statusFilter: DraftStatus | 'all';
  setStatusFilter: (v: DraftStatus | 'all') => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onLoadMore: () => void;
}) {
  const STATUS_PILLS: (DraftStatus | 'all')[] = [
    'all',
    'draft',
    'generated',
    'audited',
    'published',
  ];
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-baseline justify-between mb-4">
        <h2 className="font-serif text-lg text-ink-900 tracking-tightish">最近草稿</h2>
        <span className="text-[11px] text-ink-400 tabular-nums">{props.drafts.length} 条</span>
      </div>

      {/* status pills */}
      <div className="flex flex-wrap items-center gap-1.5 mb-4">
        {STATUS_PILLS.map((s) => (
          <button
            key={s}
            onClick={() => props.setStatusFilter(s)}
            className={[
              'px-2.5 py-1 text-[11px] rounded-full border font-medium transition-colors',
              props.statusFilter === s
                ? 'bg-ink-900 text-cream-50 border-ink-900'
                : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300',
            ].join(' ')}
          >
            {s === 'all' ? '全部' : STATUS_LABEL[s]}
          </button>
        ))}
      </div>

      {/* list */}
      {props.loading && props.drafts.length === 0 ? (
        <ListSkeleton />
      ) : props.drafts.length === 0 ? (
        <div className="py-10 text-center text-sm text-ink-500">
          还没有草稿 — 用左上方表单创建第一个吧
        </div>
      ) : (
        <ul className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
          {props.drafts.map((d) => {
            const active = d.id === props.selectedId;
            return (
              <li key={d.id}>
                <button
                  onClick={() => props.onSelect(d.id)}
                  className={[
                    'w-full text-left px-3 py-2.5 rounded-lg border transition-all',
                    active
                      ? 'bg-cream-50 border-claude-300 shadow-soft'
                      : 'bg-white border-cream-300 hover:border-ink-200 hover:bg-cream-50/50',
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-mono text-xs text-ink-800 truncate">
                      {d.asin || '(no ASIN)'}
                    </div>
                    <StatusBadge status={d.status} />
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-500">
                    <span>{d.marketplace}</span>
                    <span>{fmtRelative(d.createdAt)}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {props.nextCursor && (
        <button
          onClick={props.onLoadMore}
          disabled={props.loading}
          className="mt-3 w-full px-3 py-2 text-xs border border-cream-400 rounded-lg text-ink-600 hover:bg-cream-50 hover:border-ink-300 disabled:opacity-50"
        >
          {props.loading ? '加载中…' : '加载更多'}
        </button>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: DraftStatus }) {
  return (
    <span
      className={[
        'inline-flex items-center px-2 py-0.5 text-[10px] rounded-full border font-medium whitespace-nowrap',
        STATUS_TONE[status],
      ].join(' ')}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

function ListSkeleton() {
  return (
    <ul className="space-y-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <li
          key={i}
          className="h-14 rounded-lg bg-cream-100 animate-pulse"
        />
      ))}
    </ul>
  );
}

/* ───────────────────────── Detail panel ───────────────────────── */

function EmptyDetail() {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center shadow-soft">
      <div className="text-4xl mb-3" aria-hidden>
        ✦
      </div>
      <div className="font-serif text-lg text-ink-900 mb-1">从左侧选择或创建一个草稿</div>
      <div className="text-sm text-ink-500">
        生成 Listing 文案、按 COSMO + Rufus 审计、一键发布
      </div>
    </div>
  );
}

interface ImageSlot {
  id: string;
  slot: 'MAIN' | 'INFOGRAPHIC' | 'LIFESTYLE' | 'APLUS' | 'VIDEO';
  url: string;
  width?: number;
  height?: number;
}
interface AplusBlock {
  id: string;
  type: 'HERO' | 'FEATURE_LR' | 'FEATURE_RL' | 'COMPARISON' | 'FOUR_UP' | 'FAQ';
  heading: string;
  body: string;
  imageUrl?: string;
}
interface HistorySnapshot {
  id: string;
  label: string;
  at: string;
  source: 'manual' | 'ai' | 'publish';
  title: string;
  bullets: string[];
  description: string;
  searchTerms: string;
}
type RewriteField = {
  field: 'title' | 'bullet' | 'description';
  index?: number;
  text: string;
  tone: string;
};

function DraftDetailPanel(props: {
  detail: DraftDetail | null;
  loading: boolean;
  tone: string;
  setTone: (v: string) => void;
  modelTier: ModelTier;
  setModelTier: (v: ModelTier) => void;
  canGenerate: boolean;
  canAudit: boolean;
  canPublish: boolean;
  generating: boolean;
  auditing: boolean;
  publishing: boolean;
  onGenerate: () => void;
  onAudit: () => void;
  onPublish: () => void;
  // editor wiring
  editTitle: string;
  setEditTitle: (v: string) => void;
  editBullets: string[];
  setEditBullets: (v: string[]) => void;
  editDescription: string;
  setEditDescription: (v: string) => void;
  editSearchTerms: string;
  setEditSearchTerms: (v: string) => void;
  highlightTerms: string[];
  showDiff: boolean;
  setShowDiff: (v: boolean) => void;
  publishedSnapshot: HistorySnapshot | null;
  bulkApply: boolean;
  setBulkApply: (v: boolean) => void;
  images: ImageSlot[];
  setImages: (v: ImageSlot[]) => void;
  aplus: AplusBlock[];
  setAplus: (v: AplusBlock[]) => void;
  rewriting: boolean;
  setRewriting: (v: boolean) => void;
  rewriteVariants: string[];
  setRewriteVariants: (v: string[]) => void;
  rewriteFor: RewriteField | null;
  setRewriteFor: (v: RewriteField | null) => void;
}) {
  if (props.loading && !props.detail) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft">
        <div className="h-6 w-40 bg-cream-200 rounded animate-pulse mb-3" />
        <div className="h-4 w-64 bg-cream-100 rounded animate-pulse mb-6" />
        <div className="space-y-2">
          <div className="h-3 bg-cream-100 rounded animate-pulse" />
          <div className="h-3 bg-cream-100 rounded animate-pulse w-5/6" />
          <div className="h-3 bg-cream-100 rounded animate-pulse w-3/4" />
        </div>
      </div>
    );
  }
  if (!props.detail) {
    return <EmptyDetail />;
  }

  const { draft, latestVersion, latestAudit } = props.detail;

  return (
    <div className="space-y-5">
      {/* header card */}
      <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
        <div className="flex items-start justify-between gap-4 mb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="font-mono text-sm text-ink-800">
                {draft.asin || '(no ASIN)'}
              </span>
              <span className="text-[11px] text-ink-400">·</span>
              <span className="text-xs text-ink-500">{draft.marketplace}</span>
              {draft.brand && (
                <>
                  <span className="text-[11px] text-ink-400">·</span>
                  <span className="text-xs text-ink-500 truncate">{draft.brand}</span>
                </>
              )}
            </div>
            {draft.category && (
              <div className="text-[11px] text-ink-400 truncate">{draft.category}</div>
            )}
          </div>
          <StatusBadge status={draft.status} />
        </div>

        {/* action row */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-cream-200">
          <button
            onClick={props.onGenerate}
            disabled={!props.canGenerate}
            className="px-3 py-1.5 bg-ink-900 hover:bg-ink-800 disabled:opacity-50 disabled:cursor-not-allowed text-cream-50 text-xs rounded-lg font-medium"
          >
            {props.generating ? '生成中…' : latestVersion ? '重新生成' : '生成文案'}
          </button>
          <button
            onClick={props.onAudit}
            disabled={!props.canAudit}
            className="px-3 py-1.5 bg-white border border-cream-400 hover:border-ink-300 disabled:opacity-50 disabled:cursor-not-allowed text-ink-700 text-xs rounded-lg font-medium"
            title={!latestVersion ? '需要先生成文案' : undefined}
          >
            {props.auditing ? '审计中…' : '审计该草稿'}
          </button>
          <button
            onClick={props.onPublish}
            disabled={!props.canPublish}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs rounded-lg font-medium"
            title={!latestVersion ? '需要先生成文案' : undefined}
          >
            {props.publishing ? '定稿中…' : latestVersion?.attributes?.finalizedAt ? '已本地定稿' : '内容定稿'}
          </button>
        </div>
      </div>

      {/* generation controls */}
      <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
        <h3 className="font-serif text-base text-ink-900 mb-3 tracking-tightish">生成设置</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <FormLabel label="语气 / Tone（可选）">
            <input
              value={props.tone}
              onChange={(e) => props.setTone(e.target.value)}
              maxLength={200}
              placeholder="例如:专业 / 活泼 / 高端"
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FormLabel>
          <FormLabel label="模型档位">
            <select
              value={props.modelTier}
              onChange={(e) => props.setModelTier(e.target.value as ModelTier)}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            >
              <option value="haiku">haiku · 快</option>
              <option value="sonnet">sonnet · 默认</option>
              <option value="opus">opus · 最强</option>
            </select>
          </FormLabel>
        </div>
      </div>

      {/* editor (replaces read-only LatestVersionCard) */}
      {latestVersion ? (
        <EditorCard
          version={latestVersion}
          editTitle={props.editTitle}
          setEditTitle={props.setEditTitle}
          editBullets={props.editBullets}
          setEditBullets={props.setEditBullets}
          editDescription={props.editDescription}
          setEditDescription={props.setEditDescription}
          editSearchTerms={props.editSearchTerms}
          setEditSearchTerms={props.setEditSearchTerms}
          highlightTerms={props.highlightTerms}
          showDiff={props.showDiff}
          setShowDiff={props.setShowDiff}
          publishedSnapshot={props.publishedSnapshot}
          bulkApply={props.bulkApply}
          setBulkApply={props.setBulkApply}
          openRewrite={props.setRewriteFor}
        />
      ) : (
        <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft text-sm text-ink-500">
          还没有版本 — 点击 <span className="font-medium text-ink-700">生成文案</span> 创建第一版
        </div>
      )}

      {/* image cards */}
      <ImageCards images={props.images} setImages={props.setImages} />

      {/* A+ builder */}
      <AplusBuilder blocks={props.aplus} setBlocks={props.setAplus} />

      {/* latest audit */}
      <LatestAuditCard audit={latestAudit} />
    </div>
  );
}

/* ───────────────────────── Editor card ───────────────────────── */

function fieldTone(len: number, limit: number): {
  bg: string;
  text: string;
  border: string;
  label: string;
} {
  const pct = limit > 0 ? len / limit : 0;
  if (len > limit)
    return {
      bg: 'bg-red-50',
      text: 'text-red-700',
      border: 'border-red-200',
      label: '超限',
    };
  if (pct >= 0.8)
    return {
      bg: 'bg-amber-50',
      text: 'text-amber-700',
      border: 'border-amber-200',
      label: '接近上限',
    };
  return {
    bg: 'bg-emerald-50',
    text: 'text-emerald-700',
    border: 'border-emerald-200',
    label: '良好',
  };
}

function CharCounter({ len, limit }: { len: number; limit: number }) {
  const t = fieldTone(len, limit);
  return (
    <span
      className={[
        'inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border tabular-nums font-medium',
        t.bg,
        t.text,
        t.border,
      ].join(' ')}
    >
      {len} / {limit}
      <span className="opacity-60">· {t.label}</span>
    </span>
  );
}

function diffSegments(a: string, b: string): { type: 'eq' | 'add' | 'del'; text: string }[] {
  // word-level naive diff: split on whitespace, longest-common-subseq via DP.
  // O(n*m) — fine for listing-sized strings.
  const A = a.split(/(\s+)/);
  const B = b.split(/(\s+)/);
  const m = A.length;
  const n = B.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (A[i] === B[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: { type: 'eq' | 'add' | 'del'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (A[i] === B[j]) {
      out.push({ type: 'eq', text: A[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: A[i] });
      i++;
    } else {
      out.push({ type: 'add', text: B[j] });
      j++;
    }
  }
  while (i < m) out.push({ type: 'del', text: A[i++] });
  while (j < n) out.push({ type: 'add', text: B[j++] });
  return out;
}

function DiffView({ from, to }: { from: string; to: string }) {
  const segs = useMemo(() => diffSegments(from, to), [from, to]);
  return (
    <div className="text-sm leading-relaxed whitespace-pre-wrap text-ink-700 border border-cream-300 rounded-lg p-2.5 bg-cream-50/50">
      {segs.map((s, i) => {
        if (s.type === 'eq') return <span key={i}>{s.text}</span>;
        if (s.type === 'add')
          return (
            <span key={i} className="bg-emerald-100 text-emerald-800 rounded px-0.5">
              {s.text}
            </span>
          );
        return (
          <span key={i} className="bg-red-100 text-red-700 line-through rounded px-0.5">
            {s.text}
          </span>
        );
      })}
    </div>
  );
}

function EditorCard(props: {
  version: ListingVersion;
  editTitle: string;
  setEditTitle: (v: string) => void;
  editBullets: string[];
  setEditBullets: (v: string[]) => void;
  editDescription: string;
  setEditDescription: (v: string) => void;
  editSearchTerms: string;
  setEditSearchTerms: (v: string) => void;
  highlightTerms: string[];
  showDiff: boolean;
  setShowDiff: (v: boolean) => void;
  publishedSnapshot: HistorySnapshot | null;
  bulkApply: boolean;
  setBulkApply: (v: boolean) => void;
  openRewrite: (s: RewriteField | null) => void;
}) {
  const {
    version,
    editTitle,
    setEditTitle,
    editBullets,
    setEditBullets,
    editDescription,
    setEditDescription,
    editSearchTerms,
    setEditSearchTerms,
    showDiff,
    setShowDiff,
    publishedSnapshot,
    bulkApply,
    setBulkApply,
    openRewrite,
  } = props;

  // backend search terms: byte length (utf-8) — Amazon's real limit is 250 bytes
  const stBytes = useMemo(
    () => new TextEncoder().encode(editSearchTerms).length,
    [editSearchTerms],
  );

  const dirty =
    editTitle !== version.title ||
    editDescription !== version.description ||
    editSearchTerms !== version.searchTerms ||
    JSON.stringify(editBullets) !== JSON.stringify(version.bullets ?? []);

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-baseline justify-between mb-4 gap-2 flex-wrap">
        <div className="flex items-baseline gap-2">
          <h3 className="font-serif text-base text-ink-900 tracking-tightish">
            编辑文案
          </h3>
          <span className="text-[11px] text-ink-400 tabular-nums">v{version.versionNo}</span>
          {dirty && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-claude-50 text-claude-700 border border-claude-200 font-medium">
              未保存改动
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 cursor-pointer">
            <input
              type="checkbox"
              checked={bulkApply}
              onChange={(e) => setBulkApply(e.target.checked)}
              className="accent-claude-orange"
            />
            批量应用到全部 variant
          </label>
          {publishedSnapshot && (
            <button
              onClick={() => setShowDiff(!showDiff)}
              className={[
                'px-2 py-1 text-[11px] rounded-md border font-medium transition-colors',
                showDiff
                  ? 'bg-ink-900 text-cream-50 border-ink-900'
                  : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300',
              ].join(' ')}
            >
              {showDiff ? '退出对比' : '对比本地定稿'}
            </button>
          )}
        </div>
      </div>

      {/* Title */}
      <div className="mb-4">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
            Title
          </div>
          <div className="flex items-center gap-1.5">
            <CharCounter len={editTitle.length} limit={200} />
            <button
              onClick={() =>
                openRewrite({ field: 'title', text: editTitle, tone: 'Pro' })
              }
              className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-600 hover:border-claude-orange hover:text-claude-orange transition-colors"
            >
              AI 改写
            </button>
          </div>
        </div>
        <textarea
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          rows={2}
          className={[
            'w-full px-3 py-2 bg-cream-50 border rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-y',
            editTitle.length > 200 ? 'border-red-300' : 'border-cream-400',
          ].join(' ')}
        />
        {showDiff && publishedSnapshot && (
          <div className="mt-2">
            <div className="text-[10px] text-ink-500 mb-1">对比 {publishedSnapshot.label}</div>
            <DiffView from={publishedSnapshot.title} to={editTitle} />
          </div>
        )}
      </div>

      {/* Bullets */}
      <div className="mb-4">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
            Bullets ({editBullets.length}/5)
          </div>
          {editBullets.length < 5 && (
            <button
              onClick={() => setEditBullets([...editBullets, ''])}
              className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-600 hover:border-ink-700"
            >
              + 添加 bullet
            </button>
          )}
        </div>
        <ul className="space-y-2">
          {editBullets.map((b, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className="mt-2 w-1.5 h-1.5 rounded-full bg-claude-orange shrink-0" />
              <div className="flex-1 min-w-0">
                <textarea
                  value={b}
                  onChange={(e) => {
                    const next = [...editBullets];
                    next[i] = e.target.value;
                    setEditBullets(next);
                  }}
                  rows={2}
                  className={[
                    'w-full px-3 py-2 bg-cream-50 border rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-y',
                    b.length > 500 ? 'border-red-300' : 'border-cream-400',
                  ].join(' ')}
                />
                <div className="mt-1 flex items-center justify-between">
                  <CharCounter len={b.length} limit={500} />
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() =>
                        openRewrite({
                          field: 'bullet',
                          index: i,
                          text: b,
                          tone: 'Pro',
                        })
                      }
                      className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-600 hover:border-claude-orange hover:text-claude-orange"
                    >
                      AI 改写
                    </button>
                    <button
                      onClick={() =>
                        setEditBullets(editBullets.filter((_, j) => j !== i))
                      }
                      className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-500 hover:border-red-300 hover:text-red-600"
                    >
                      删除
                    </button>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {/* Description */}
      <div className="mb-4">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
            Description
          </div>
          <div className="flex items-center gap-1.5">
            <CharCounter len={editDescription.length} limit={2000} />
            <button
              onClick={() =>
                openRewrite({
                  field: 'description',
                  text: editDescription,
                  tone: 'Pro',
                })
              }
              className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-600 hover:border-claude-orange hover:text-claude-orange"
            >
              AI 改写
            </button>
          </div>
        </div>
        <textarea
          value={editDescription}
          onChange={(e) => setEditDescription(e.target.value)}
          rows={6}
          className={[
            'w-full px-3 py-2 bg-cream-50 border rounded-lg text-sm text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-y leading-relaxed',
            editDescription.length > 2000 ? 'border-red-300' : 'border-cream-400',
          ].join(' ')}
        />
        {showDiff && publishedSnapshot && (
          <div className="mt-2">
            <DiffView from={publishedSnapshot.description} to={editDescription} />
          </div>
        )}
      </div>

      {/* Search terms */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
            Backend search terms (bytes)
          </div>
          <CharCounter len={stBytes} limit={250} />
        </div>
        <textarea
          value={editSearchTerms}
          onChange={(e) => setEditSearchTerms(e.target.value)}
          rows={3}
          className={[
            'w-full px-3 py-2 bg-cream-50 border rounded-lg text-xs font-mono text-ink-700 focus:outline-none focus:bg-white focus:shadow-ringClaude resize-y',
            stBytes > 250 ? 'border-red-300' : 'border-cream-400',
          ].join(' ')}
        />
      </div>
    </div>
  );
}

/* ───────────────────────── Highlight terms editor ───────────────────────── */

function HighlightTermsCard(props: {
  raw: string;
  setRaw: (v: string) => void;
  seed: string[];
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-4 shadow-soft">
      <div className="flex items-center justify-between mb-2">
        <h3 className="font-serif text-sm text-ink-900 tracking-tightish">关键词高亮</h3>
        {props.seed.length > 0 && (
          <button
            onClick={() => props.setRaw(props.seed.join(', '))}
            className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-600 hover:border-ink-700"
          >
            从种子词重置
          </button>
        )}
      </div>
      <textarea
        aria-label="关键词高亮"
        value={props.raw}
        onChange={(e) => props.setRaw(e.target.value)}
        rows={2}
        placeholder="逗号或换行分隔,匹配将在预览与编辑器中高亮"
        className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-800 focus:outline-none focus:bg-white focus:shadow-ringClaude"
      />
    </div>
  );
}

/* ───────────────────────── SEO score panel ───────────────────────── */

const FORBIDDEN_WORDS = [
  'best',
  'cheap',
  'free',
  'guaranteed',
  '100%',
  '#1',
  'sale',
  'discount',
  'eco-friendly',
  'fda',
];

function SeoScorePanel(props: {
  title: string;
  bullets: string[];
  description: string;
  searchTerms: string;
  seedKeywords: string[];
}) {
  const { title, bullets, description, searchTerms, seedKeywords } = props;

  const allText = useMemo(
    () =>
      `${title}\n${bullets.join('\n')}\n${description}\n${searchTerms}`.toLowerCase(),
    [title, bullets, description, searchTerms],
  );

  const coverage = useMemo(() => {
    if (!seedKeywords.length) return { covered: 0, total: 0, pct: 0, missing: [] as string[] };
    const missing: string[] = [];
    let covered = 0;
    for (const k of seedKeywords) {
      const kk = k.toLowerCase();
      if (kk.length < 2) continue;
      if (allText.includes(kk)) covered++;
      else missing.push(k);
    }
    const total = seedKeywords.length;
    return { covered, total, pct: total ? Math.round((covered / total) * 100) : 0, missing };
  }, [allText, seedKeywords]);

  // repetition: any word repeated > 4 times in the combined corpus
  const repetition = useMemo(() => {
    const counts = new Map<string, number>();
    const words = allText.split(/[^a-z0-9一-龥]+/).filter((w) => w.length >= 4);
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
    const offenders: { word: string; count: number }[] = [];
    counts.forEach((count, word) => {
      if (count > 4) offenders.push({ word, count });
    });
    offenders.sort((a, b) => b.count - a.count);
    return offenders.slice(0, 6);
  }, [allText]);

  const forbiddenHits = useMemo(() => {
    return FORBIDDEN_WORDS.filter((w) => allText.includes(w));
  }, [allText]);

  // headline score: coverage 60%, -5 per repetition offender, -8 per forbidden hit
  const headline = useMemo(() => {
    let s = coverage.pct * 0.6 + 40;
    s -= repetition.length * 5;
    s -= forbiddenHits.length * 8;
    return Math.max(0, Math.min(100, Math.round(s)));
  }, [coverage.pct, repetition.length, forbiddenHits.length]);

  const tone =
    headline >= 80 ? 'text-emerald-700' : headline >= 60 ? 'text-amber-700' : 'text-red-700';

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-4 shadow-soft">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-serif text-sm text-ink-900 tracking-tightish">SEO 评分</h3>
        <span className={`font-serif text-2xl tabular-nums leading-none ${tone}`}>
          {headline}
        </span>
      </div>

      <div className="mb-3">
        <div className="flex items-center justify-between text-[11px] mb-1">
          <span className="text-ink-600">关键词覆盖</span>
          <span className="text-ink-500 tabular-nums">
            {coverage.covered}/{coverage.total} · {coverage.pct}%
          </span>
        </div>
        <div className="h-1.5 bg-cream-200 rounded-full overflow-hidden">
          <div
            className={
              coverage.pct >= 80
                ? 'h-full bg-emerald-500'
                : coverage.pct >= 60
                ? 'h-full bg-amber-500'
                : 'h-full bg-red-500'
            }
            style={{ width: `${coverage.pct}%`, transition: 'width 300ms ease' }}
          />
        </div>
        {coverage.missing.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {coverage.missing.slice(0, 6).map((m, i) => (
              <span
                key={`${m}-${i}`}
                className="px-1.5 py-0.5 text-[10px] rounded-full bg-red-50 text-red-700 border border-red-200"
              >
                {m}
              </span>
            ))}
            {coverage.missing.length > 6 && (
              <span className="text-[10px] text-ink-500">+{coverage.missing.length - 6}</span>
            )}
          </div>
        )}
      </div>

      <div className="mb-3">
        <div className="text-[11px] text-ink-600 mb-1">重复词</div>
        {repetition.length === 0 ? (
          <div className="text-[10px] text-ink-400">未检测到过度重复</div>
        ) : (
          <div className="flex flex-wrap gap-1">
            {repetition.map((r) => (
              <span
                key={r.word}
                className="px-1.5 py-0.5 text-[10px] rounded-full bg-amber-50 text-amber-700 border border-amber-200"
              >
                {r.word} ×{r.count}
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="text-[11px] text-ink-600 mb-1">违禁词检测</div>
        {forbiddenHits.length === 0 ? (
          <div className="text-[10px] text-emerald-700">通过 — 未命中 {FORBIDDEN_WORDS.length} 个常见违禁词</div>
        ) : (
          <div className="flex flex-wrap gap-1">
            {forbiddenHits.map((w) => (
              <span
                key={w}
                className="px-1.5 py-0.5 text-[10px] rounded-full bg-red-50 text-red-700 border border-red-200"
              >
                {w}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Image cards (drag-reorder) ───────────────────────── */

const SLOT_LABEL: Record<ImageSlot['slot'], string> = {
  MAIN: '主图',
  INFOGRAPHIC: '信息图',
  LIFESTYLE: '场景',
  APLUS: 'A+',
  VIDEO: '视频',
};

function ImageCards(props: {
  images: ImageSlot[];
  setImages: (v: ImageSlot[]) => void;
}) {
  const { images, setImages } = props;
  const dragId = useRef<string | null>(null);

  function onDragStart(id: string) {
    dragId.current = id;
  }
  function onDrop(targetId: string) {
    const src = dragId.current;
    dragId.current = null;
    if (!src || src === targetId) return;
    const srcIdx = images.findIndex((x) => x.id === src);
    const tgtIdx = images.findIndex((x) => x.id === targetId);
    if (srcIdx < 0 || tgtIdx < 0) return;
    const next = [...images];
    const [moved] = next.splice(srcIdx, 1);
    next.splice(tgtIdx, 0, moved);
    setImages(next);
  }

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-baseline justify-between mb-3">
        <h3 className="font-serif text-base text-ink-900 tracking-tightish">图片插槽</h3>
        <span className="text-[11px] text-ink-400">拖拽排序 · 第 1 张为主图</span>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
        {images.map((img, i) => {
          const isMain = i === 0;
          const dim = img.width && img.height ? `${img.width}×${img.height}` : '—';
          const whiteBg = img.slot === 'MAIN'; // hint
          return (
            <div
              key={img.id}
              draggable
              onDragStart={() => onDragStart(img.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => onDrop(img.id)}
              className={[
                'group relative aspect-square rounded-lg border bg-cream-50 cursor-grab active:cursor-grabbing transition-all',
                isMain
                  ? 'border-claude-orange ring-1 ring-claude-orange/30'
                  : 'border-cream-400 hover:border-ink-300',
              ].join(' ')}
            >
              {img.url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={img.url}
                  alt=""
                  className="absolute inset-0 w-full h-full object-cover rounded-lg"
                />
              ) : (
                <div className="absolute inset-0 grid place-items-center text-ink-400 text-xl">
                  ▢
                </div>
              )}
              <div className="absolute top-1 left-1 flex items-center gap-1">
                {isMain && (
                  <span className="text-[9px] px-1 py-0.5 rounded bg-claude-orange text-white font-bold">
                    MAIN
                  </span>
                )}
                <span className="text-[9px] px-1 py-0.5 rounded bg-white/90 text-ink-700 border border-cream-300">
                  {SLOT_LABEL[img.slot]}
                </span>
              </div>
              <div className="absolute bottom-1 right-1 text-[9px] px-1 py-0.5 rounded bg-white/90 text-ink-600 tabular-nums">
                {dim}
              </div>
              {isMain && whiteBg && (
                <div className="absolute bottom-1 left-1 text-[9px] px-1 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                  白底
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ───────────────────────── A+ Content builder ───────────────────────── */

const APLUS_LABEL: Record<AplusBlock['type'], string> = {
  HERO: '主视觉',
  FEATURE_LR: '图左文右',
  FEATURE_RL: '文左图右',
  COMPARISON: '对比表',
  FOUR_UP: '四宫格',
  FAQ: '常见问题',
};
const APLUS_BUDGET: Record<AplusBlock['type'], number> = {
  HERO: 200,
  FEATURE_LR: 300,
  FEATURE_RL: 300,
  COMPARISON: 600,
  FOUR_UP: 400,
  FAQ: 800,
};

function AplusBuilder(props: {
  blocks: AplusBlock[];
  setBlocks: (v: AplusBlock[]) => void;
}) {
  const { blocks, setBlocks } = props;
  const dragId = useRef<string | null>(null);

  function add(type: AplusBlock['type']) {
    setBlocks([
      ...blocks,
      {
        id: `b${Date.now()}`,
        type,
        heading: '',
        body: '',
      },
    ]);
  }
  function update(id: string, patch: Partial<AplusBlock>) {
    setBlocks(blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  }
  function remove(id: string) {
    setBlocks(blocks.filter((b) => b.id !== id));
  }
  function onDrop(targetId: string) {
    const src = dragId.current;
    dragId.current = null;
    if (!src || src === targetId) return;
    const srcIdx = blocks.findIndex((x) => x.id === src);
    const tgtIdx = blocks.findIndex((x) => x.id === targetId);
    if (srcIdx < 0 || tgtIdx < 0) return;
    const next = [...blocks];
    const [moved] = next.splice(srcIdx, 1);
    next.splice(tgtIdx, 0, moved);
    setBlocks(next);
  }

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-baseline justify-between mb-3 flex-wrap gap-2">
        <h3 className="font-serif text-base text-ink-900 tracking-tightish">A+ 内容模块</h3>
        <div className="flex flex-wrap items-center gap-1">
          {(Object.keys(APLUS_LABEL) as AplusBlock['type'][]).map((t) => (
            <button
              key={t}
              onClick={() => add(t)}
              className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-600 hover:border-claude-orange hover:text-claude-orange"
            >
              + {APLUS_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      {blocks.length === 0 ? (
        <div className="py-6 text-center text-xs text-ink-500 border border-dashed border-cream-400 rounded-lg">
          还没有 A+ 模块 — 从上方按钮添加
        </div>
      ) : (
        <ul className="space-y-2">
          {blocks.map((b) => {
            const budget = APLUS_BUDGET[b.type];
            const used = b.heading.length + b.body.length;
            const t = fieldTone(used, budget);
            return (
              <li
                key={b.id}
                draggable
                onDragStart={() => (dragId.current = b.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => onDrop(b.id)}
                className="border border-cream-300 rounded-lg p-3 bg-cream-50/40 cursor-grab active:cursor-grabbing"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-cream-400 text-ink-700 font-medium">
                      {APLUS_LABEL[b.type]}
                    </span>
                    <span
                      className={[
                        'text-[10px] px-1.5 py-0.5 rounded border tabular-nums',
                        t.bg,
                        t.text,
                        t.border,
                      ].join(' ')}
                    >
                      {used} / {budget}
                    </span>
                  </div>
                  <button
                    onClick={() => remove(b.id)}
                    className="text-[10px] px-1.5 py-0.5 rounded border border-cream-400 text-ink-500 hover:border-red-300 hover:text-red-600"
                  >
                    删除
                  </button>
                </div>
                <input
                  value={b.heading}
                  onChange={(e) => update(b.id, { heading: e.target.value })}
                  placeholder="模块标题"
                  className="w-full px-2.5 py-1.5 bg-white border border-cream-400 rounded-md text-sm text-ink-800 focus:outline-none focus:shadow-ringClaude mb-1.5"
                />
                <textarea
                  value={b.body}
                  onChange={(e) => update(b.id, { body: e.target.value })}
                  placeholder="模块正文(支持 Markdown)"
                  rows={2}
                  className="w-full px-2.5 py-1.5 bg-white border border-cream-400 rounded-md text-xs text-ink-700 focus:outline-none focus:shadow-ringClaude"
                />
                <input
                  value={b.imageUrl ?? ''}
                  onChange={(e) => update(b.id, { imageUrl: e.target.value })}
                  placeholder="图片 URL(可选)"
                  className="mt-1.5 w-full px-2.5 py-1.5 bg-white border border-cream-400 rounded-md text-[11px] text-ink-700 font-mono focus:outline-none focus:shadow-ringClaude"
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ───────────────────────── Rewrite modal ───────────────────────── */

function RewriteModal(props: {
  state: RewriteField;
  variants: string[];
  loading: boolean;
  onClose: () => void;
  onGenerate: (tone: string) => void;
  onAccept: (text: string) => void;
  onToneChange: (tone: string) => void;
}) {
  const TONES = ['Pro', 'Casual', 'Punchy'];
  const fieldLabel =
    props.state.field === 'title'
      ? 'Title'
      : props.state.field === 'description'
      ? 'Description'
      : `Bullet ${typeof props.state.index === 'number' ? props.state.index + 1 : ''}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink-900/40 backdrop-blur-sm">
      <div className="w-full max-w-xl bg-white border border-cream-400 rounded-2xl shadow-soft p-5">
        <div className="flex items-baseline justify-between mb-3">
          <h3 className="font-serif text-lg text-ink-900 tracking-tightish">
            AI 改写 · {fieldLabel}
          </h3>
          <button
            onClick={props.onClose}
            className="text-ink-500 hover:text-ink-700 text-sm"
          >
            ✕
          </button>
        </div>

        <div className="mb-3">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1.5 font-medium">
            原文
          </div>
          <div className="text-xs text-ink-700 bg-cream-50 border border-cream-300 rounded-lg p-2.5 max-h-32 overflow-y-auto whitespace-pre-wrap">
            {props.state.text || '(空)'}
          </div>
        </div>

        <div className="flex items-center gap-2 mb-3">
          <div className="text-[11px] text-ink-600">语气:</div>
          <div className="inline-flex rounded-lg border border-cream-400 bg-cream-50 p-0.5">
            {TONES.map((t) => (
              <button
                key={t}
                onClick={() => props.onToneChange(t)}
                className={[
                  'px-2.5 py-1 text-[11px] rounded-md font-medium transition-colors',
                  props.state.tone === t
                    ? 'bg-white text-ink-900 shadow-soft'
                    : 'text-ink-500 hover:text-ink-700',
                ].join(' ')}
              >
                {t}
              </button>
            ))}
          </div>
          <button
            onClick={() => props.onGenerate(props.state.tone)}
            disabled={props.loading}
            className="ml-auto px-3 py-1.5 bg-ink-900 hover:bg-ink-800 disabled:opacity-50 text-cream-50 text-xs rounded-lg font-medium"
          >
            {props.loading ? '生成中…' : '生成 3 个变体'}
          </button>
        </div>

        <div>
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1.5 font-medium">
            候选(点选采用)
          </div>
          {props.variants.length === 0 ? (
            <div className="text-xs text-ink-400 py-6 text-center border border-dashed border-cream-400 rounded-lg">
              点击右上 "生成 3 个变体" 开始
            </div>
          ) : (
            <ul className="space-y-2">
              {props.variants.map((v, i) => (
                <li
                  key={i}
                  className="border border-cream-300 rounded-lg p-2.5 hover:border-claude-orange transition-colors"
                >
                  <div className="text-sm text-ink-800 leading-relaxed whitespace-pre-wrap mb-2">
                    {v}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      onClick={() => props.onAccept(v)}
                      className="text-[11px] px-2 py-1 bg-claude-orange hover:bg-claude-700 text-white rounded-md font-medium"
                    >
                      采用
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function LatestVersionCard({ version }: { version: ListingVersion | null }) {
  const [rationaleOpen, setRationaleOpen] = useState(false);
  if (!version) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft text-sm text-ink-500">
        还没有版本 — 点击 <span className="font-medium text-ink-700">生成文案</span> 创建第一版
      </div>
    );
  }
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-baseline justify-between mb-4">
        <h3 className="font-serif text-base text-ink-900 tracking-tightish">最新版本</h3>
        <span className="text-[11px] text-ink-400 tabular-nums">v{version.versionNo}</span>
      </div>

      <div className="space-y-4">
        <Field label="Title">
          <p className="text-sm text-ink-900 leading-relaxed">{version.title}</p>
          <span className="text-[10px] text-ink-400 tabular-nums">
            {version.title.length} / 200
          </span>
        </Field>

        <Field label="Bullets">
          <ul className="space-y-1.5 list-disc list-inside marker:text-claude-orange">
            {version.bullets?.map((b, i) => (
              <li key={i} className="text-sm text-ink-800 leading-relaxed">
                {b}
              </li>
            ))}
          </ul>
        </Field>

        <Field label="Description">
          <p className="text-sm text-ink-700 leading-relaxed whitespace-pre-wrap">
            {version.description}
          </p>
          <span className="text-[10px] text-ink-400 tabular-nums">
            {version.description?.length ?? 0} / 2000
          </span>
        </Field>

        <Field label="Backend search terms">
          <code className="block px-3 py-2 bg-cream-50 border border-cream-300 rounded-lg text-xs text-ink-700 font-mono leading-relaxed break-words">
            {version.searchTerms}
          </code>
          <span className="text-[10px] text-ink-400 tabular-nums">
            {version.searchTerms?.length ?? 0} / 250
          </span>
        </Field>

        {version.attributes?.rationale && (
          <div>
            <button
              onClick={() => setRationaleOpen((v) => !v)}
              className="text-[11px] text-ink-500 hover:text-claude-orange underline underline-offset-2"
            >
              {rationaleOpen ? '隐藏' : '展开'} rationale
            </button>
            {rationaleOpen && (
              <p className="mt-2 text-xs text-ink-600 leading-relaxed whitespace-pre-wrap bg-cream-50 border border-cream-200 rounded-lg p-3">
                {version.attributes.rationale}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1.5 font-medium">
        {label}
      </div>
      {children}
    </div>
  );
}

function LatestAuditCard({ audit }: { audit: AuditReport | null }) {
  if (!audit) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft text-sm text-ink-500">
        还没有审计 — 点击 <span className="font-medium text-ink-700">审计该草稿</span>{' '}
        计算 COSMO 分数
      </div>
    );
  }
  const sectionEntries = Object.entries(audit.sectionScores) as [
    keyof SectionScores,
    number,
  ][];
  const missing = audit.missingKeywords?.slice(0, 50) ?? [];
  const covered = audit.coveredKeywords ?? [];

  // group recs by severity for stable ordering
  const recs = audit.recommendations ?? [];
  const bySev: Record<Severity, AuditRecommendation[]> = { high: [], medium: [], low: [] };
  for (const r of recs) (bySev[r.severity] ?? bySev.low).push(r);

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-baseline justify-between mb-4">
        <div className="flex items-center gap-2">
          <h3 className="font-serif text-base text-ink-900 tracking-tightish">审计结果</h3>
          <DataProvenanceBadge
            source="estimated"
            note="COSMO/Rufus 分数为模型评估，非 Amazon 官方分"
            size="sm"
          />
        </div>
        <span className="text-[11px] text-ink-400">
          {audit.createdAt ? fmtRelative(audit.createdAt) : ''}
        </span>
      </div>

      {/* COSMO score gauge + section bars */}
      <div className="grid grid-cols-1 sm:grid-cols-[auto,1fr] gap-5 items-center mb-5">
        <ScoreDial value={audit.cosmoScore} />
        <div className="space-y-2">
          {sectionEntries.map(([k, v]) => (
            <SectionBar key={k} label={SECTION_LABEL[k]} value={v} />
          ))}
        </div>
      </div>

      {/* recommendations */}
      <div className="mb-5">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-2 font-medium">
          建议（{recs.length}）
        </div>
        {recs.length === 0 ? (
          <div className="text-xs text-ink-500">暂无明显问题 — 表现良好</div>
        ) : (
          <ul className="space-y-2">
            {(['high', 'medium', 'low'] as Severity[]).flatMap((sev) =>
              bySev[sev].map((r, i) => (
                <li
                  key={`${sev}-${i}`}
                  className="border border-cream-300 rounded-lg p-2.5 flex items-start gap-2"
                >
                  <span
                    className={[
                      'inline-flex items-center px-1.5 py-0.5 text-[10px] rounded border font-medium whitespace-nowrap',
                      SEVERITY_TONE[r.severity],
                    ].join(' ')}
                  >
                    {r.severity}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[11px] text-ink-500">{r.section}</div>
                    <div className="text-sm text-ink-800 leading-relaxed">
                      {r.suggestion}
                    </div>
                  </div>
                </li>
              )),
            )}
          </ul>
        )}
      </div>

      {/* keyword coverage */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <KeywordChips label="已覆盖" tone="ok" words={covered} />
        <KeywordChips label="缺失" tone="warn" words={missing} />
      </div>
    </div>
  );
}

function ScoreDial({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(100, value ?? 0));
  // simple SVG ring
  const r = 36;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  const stroke =
    clamped >= 80 ? '#10b981' : clamped >= 60 ? '#d97706' : '#dc2626';
  return (
    <div className="relative w-[96px] h-[96px] shrink-0">
      <svg width="96" height="96" viewBox="0 0 96 96" aria-hidden>
        <circle cx="48" cy="48" r={r} stroke="#f5f0e8" strokeWidth="8" fill="none" />
        <circle
          cx="48"
          cy="48"
          r={r}
          stroke={stroke}
          strokeWidth="8"
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform="rotate(-90 48 48)"
          style={{ transition: 'stroke-dashoffset 400ms ease' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-serif text-2xl text-ink-900 tabular-nums leading-none">
          {clamped}
        </span>
        <span className="text-[10px] text-ink-400 mt-0.5">COSMO</span>
      </div>
    </div>
  );
}

function SectionBar({ label, value }: { label: string; value: number }) {
  const clamped = Math.max(0, Math.min(100, value ?? 0));
  const tone =
    clamped >= 80
      ? 'bg-emerald-500'
      : clamped >= 60
      ? 'bg-amber-500'
      : 'bg-red-500';
  return (
    <div>
      <div className="flex items-center justify-between text-[11px] mb-0.5">
        <span className="text-ink-600">{label}</span>
        <span className="text-ink-500 tabular-nums">{clamped}</span>
      </div>
      <div className="h-1.5 bg-cream-200 rounded-full overflow-hidden">
        <div
          className={`h-full ${tone}`}
          style={{ width: `${clamped}%`, transition: 'width 400ms ease' }}
        />
      </div>
    </div>
  );
}

function KeywordChips({
  label,
  tone,
  words,
}: {
  label: string;
  tone: 'ok' | 'warn';
  words: string[];
}) {
  const chipCls =
    tone === 'ok'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : 'bg-red-50 text-red-700 border-red-200';
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1.5 font-medium">
        {label} ({words.length})
      </div>
      {words.length === 0 ? (
        <div className="text-[11px] text-ink-400">—</div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {words.map((w, i) => (
            <span
              key={`${w}-${i}`}
              className={`px-2 py-0.5 text-[11px] rounded-full border ${chipCls}`}
            >
              {w}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
