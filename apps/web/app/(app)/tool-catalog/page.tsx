'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { PageHeader, Chip, LoadingRow, EmptyState, Button } from '@/components/ui/primitives';
import { SchemaForm } from '@/components/tool-catalog/schema-form';
import {
  JsonTree,
  StatusBadge,
  SchemaDocPanel,
  pushHistory,
  recentHistory,
  successRate24h,
  readPresets,
  savePreset,
  deletePreset,
  buildCurl,
  buildShareLink,
  decodeSharedInput,
  type HistoryEntry,
  type Preset,
} from '@/components/tool-catalog/playground-extras';

/**
 * /tool-catalog — MCP 工具目录浏览器 + 调试器
 *
 * 设计与 /settings/integrations 同源:
 *   - 顶部 PageHeader + 描述
 *   - 搜索框 + 类别 chips（来自后端 facet）
 *   - 工具卡片网格（3 列 desktop / 2 lg / 1 mobile）
 *   - 点击卡片打开右侧 Dialog: 显示 input_schema → 表单生成器 → 调用 → pretty-print
 *
 * 调用权限:
 *   - 列表/详情:任意已登录用户
 *   - 调用:owner/admin（后端 AdminGuard 把关）—— UI 上 403 时优雅退化为只读
 */

interface ToolEntry {
  name: string;
  description: string;
  inputSchema: any;
  category: string;
  estimateCredits: number | null;
  preferredTier: string | null;
  complexity: string | null;
  requiresApproval: boolean;
  avgDurationSec: number | null;
  cacheTtlSeconds: number | null;
  likelyFollowedBy: string[];
}

interface CatalogPage {
  items: ToolEntry[];
  total: number;
  page: number;
  pageSize: number;
  categories: Array<{ key: string; count: number }>;
}

const PAGE_SIZE = 24;

export default function ToolCatalogPage() {
  return (
    <Suspense fallback={<LoadingRow label="…" />}>
      <ToolCatalogInner />
    </Suspense>
  );
}

function ToolCatalogInner() {
  const t = useTranslations('toolCatalog');
  const sp = useSearchParams();

  const [data, setData] = useState<CatalogPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('');
  const [page, setPage] = useState(1);

  const [openTool, setOpenTool] = useState<ToolEntry | null>(null);
  const [prefilledInput, setPrefilledInput] = useState<Record<string, unknown> | null>(null);

  // honor ?tool=...&input=... share links — auto-open the matching tool once data lands
  useEffect(() => {
    const want = sp?.get('tool');
    if (!want || !data || openTool) return;
    const match = data.items.find((it) => it.name === want);
    if (match) {
      setPrefilledInput(decodeSharedInput(sp?.get('input') ?? null));
      setOpenTool(match);
    }
  }, [sp, data, openTool]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (query.trim()) params.set('q', query.trim());
      if (category) params.set('category', category);
      try {
        const token = getToken();
        const res = await fetch(`/api/v1/tools/catalog?${params}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = (await res.json()) as CatalogPage;
        setData(j);
      } catch (e: any) {
        if (e?.name !== 'AbortError') setError(e?.message ?? 'load failed');
      } finally {
        setLoading(false);
      }
    },
    [page, query, category],
  );

  // debounce search
  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => load(ctrl.signal), 250);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [load]);

  const totalPages = useMemo(
    () => (data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1),
    [data],
  );

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      <PageHeader
        eyebrow={t('eyebrow')}
        title={t('title')}
        subtitle={t('subtitle')}
      />

      {/* search + category chips */}
      <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:w-80">
          <input
            type="search"
            aria-label={t('searchPlaceholder')}
            placeholder={t('searchPlaceholder')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            className="w-full pl-9 pr-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">⌕</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <CategoryChip label={t('allCategories')} active={!category} onClick={() => { setCategory(''); setPage(1); }} />
          {(data?.categories ?? []).map((c) => (
            <CategoryChip
              key={c.key}
              label={`${c.key} (${c.count})`}
              active={category === c.key}
              onClick={() => { setCategory(c.key); setPage(1); }}
            />
          ))}
        </div>
      </div>

      {/* grid */}
      {loading && !data ? (
        <LoadingRow label={t('loading')} />
      ) : error ? (
        <EmptyState icon="⚠" title={t('loadFailed')} hint={error} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          icon="⌕"
          title={t('emptyTitle')}
          hint={t('emptyHint')}
          action={
            <Button variant="secondary" size="sm" onClick={() => { setQuery(''); setCategory(''); setPage(1); }}>
              {t('clearFilters')}
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {data.items.map((tool) => (
              <ToolCard key={tool.name} tool={tool} onOpen={() => setOpenTool(tool)} />
            ))}
          </div>

          {/* pagination */}
          {totalPages > 1 && (
            <div className="mt-8 flex items-center justify-center gap-2 text-xs text-ink-600">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 bg-white border border-cream-400 rounded-lg disabled:opacity-40 hover:border-ink-300"
              >
                ← {t('prev')}
              </button>
              <span className="px-2 text-ink-500">
                {page} / {totalPages} · {t('total', { count: data.total })}
              </span>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 bg-white border border-cream-400 rounded-lg disabled:opacity-40 hover:border-ink-300"
              >
                {t('next')} →
              </button>
            </div>
          )}
        </>
      )}

      {openTool && (
        <InvokeDialog
          tool={openTool}
          initialInput={prefilledInput}
          onClose={() => { setOpenTool(null); setPrefilledInput(null); }}
        />
      )}
    </main>
  );
}

/* ───────────── sub-components ───────────── */

function CategoryChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={[
        'px-3 py-1.5 text-xs rounded-full border font-medium transition-colors',
        'focus:outline-none focus-visible:shadow-ringClaude',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400 hover:bg-cream-50',
      ].join(' ')}
    >
      {label}
    </button>
  );
}

function ToolCard({ tool, onOpen }: { tool: ToolEntry; onOpen: () => void }) {
  // Read 24h success rate from local history (set after first user invocation).
  // Recompute on each render is cheap — bound by MAX_HISTORY = 100 entries / tool.
  const [stats, setStats] = useState<{ rate: number; sample: number }>({ rate: 0, sample: 0 });
  useEffect(() => { setStats(successRate24h(tool.name)); }, [tool.name]);

  const rateTone: 'success' | 'warn' | 'danger' | 'neutral' =
    stats.sample === 0 ? 'neutral'
    : stats.rate >= 0.95 ? 'success'
    : stats.rate >= 0.75 ? 'warn'
    : 'danger';

  return (
    <button
      onClick={onOpen}
      className="group text-left bg-white border border-cream-400 rounded-2xl p-5 flex flex-col min-h-[208px] relative transition-all duration-200 hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 focus:outline-none focus-visible:shadow-ringClaude"
    >
      <div className="flex items-start justify-between mb-4">
        <div
          className="w-11 h-11 rounded-lg flex items-center justify-center font-serif text-base text-white shadow-soft bg-ink-800"
          aria-hidden
        >
          {tool.name.slice(0, 2).toUpperCase()}
        </div>
        <Chip tone="orange">{tool.category}</Chip>
      </div>

      <div className="mb-4 flex-1">
        <h3 className="font-serif text-base text-ink-900 mb-1 tracking-tightish break-all">
          {tool.name}
        </h3>
        <p className="text-xs text-ink-500 leading-relaxed line-clamp-3">
          {tool.description || '(无描述)'}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-cream-200">
        {tool.preferredTier && <Chip tone="neutral">{tool.preferredTier}</Chip>}
        {tool.complexity && <Chip tone="neutral">{tool.complexity}</Chip>}
        {tool.requiresApproval && <Chip tone="warn">approval</Chip>}
        {tool.cacheTtlSeconds != null && <Chip tone="success">cache {tool.cacheTtlSeconds}s</Chip>}
        {tool.estimateCredits != null && tool.estimateCredits > 0 && (
          <Chip tone="orange">~{tool.estimateCredits} cr</Chip>
        )}
        {stats.sample > 0 && (
          <Chip tone={rateTone}>
            {Math.round(stats.rate * 100)}% · {stats.sample} runs/24h
          </Chip>
        )}
      </div>

      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </button>
  );
}

function InvokeDialog({
  tool,
  initialInput,
  onClose,
}: {
  tool: ToolEntry;
  initialInput: Record<string, unknown> | null;
  onClose: () => void;
}) {
  const t = useTranslations('toolCatalog');
  const [input, setInput] = useState<Record<string, unknown>>(initialInput ?? {});
  const [valid, setValid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [tab, setTab] = useState<'tree' | 'raw'>('tree');

  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [showCurl, setShowCurl] = useState(false);
  const [redactCurl, setRedactCurl] = useState(true);

  useEffect(() => { setHistory(recentHistory(tool.name, 10)); }, [tool.name]);
  useEffect(() => { setPresets(readPresets(tool.name)); }, [tool.name]);

  useEffect(() => {
    function onEsc(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  // missing-required preview (pre-submit)
  const requiredKeys: string[] = useMemo(
    () => (Array.isArray(tool.inputSchema?.required) ? tool.inputSchema.required : []),
    [tool.inputSchema],
  );
  const missingRequired = useMemo(
    () => requiredKeys.filter((k) => {
      const v = (input as any)[k];
      if (v === undefined || v === null) return true;
      if (typeof v === 'string' && v.trim() === '') return true;
      if (Array.isArray(v) && v.length === 0) return true;
      return false;
    }),
    [requiredKeys, input],
  );

  const run = useCallback(async () => {
    if (!valid) {
      toast.error(`Missing required: ${missingRequired.join(', ')}`);
      return;
    }
    setSubmitting(true);
    setError(null);
    setResult(null);
    setStatus(null);
    setDuration(null);
    const startedAt = Date.now();
    let resStatus = 0;
    let okFlag = false;
    try {
      const token = getToken();
      const res = await fetch('/api/v1/tools/invoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ name: tool.name, input }),
      });
      resStatus = res.status;
      setStatus(res.status);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.detail || body?.message || `HTTP ${res.status}`;
        if (res.status === 403) toast.error(t('forbidden'));
        setError(msg);
        return;
      }
      okFlag = true;
      setResult(body);
    } catch (e: any) {
      setError(e?.message ?? 'request failed');
    } finally {
      const dur = Date.now() - startedAt;
      setDuration(dur);
      setSubmitting(false);
      pushHistory(tool.name, { ts: startedAt, status: resStatus, durationMs: dur, input, ok: okFlag });
      setHistory(recentHistory(tool.name, 10));
    }
  }, [tool, input, t, valid, missingRequired]);

  const copyCurl = useCallback(async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const txt = buildCurl({ origin, toolName: tool.name, input, token: getToken(), redact: redactCurl });
    try {
      await navigator.clipboard.writeText(txt);
      toast.success(redactCurl ? 'cURL copied (token redacted)' : 'cURL copied');
    } catch {
      toast.error('Clipboard blocked');
    }
  }, [tool.name, input, redactCurl]);

  const copyShare = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const url = buildShareLink({
      origin: window.location.origin,
      pathname: window.location.pathname,
      toolName: tool.name,
      input,
    });
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Share link copied');
    } catch {
      toast.error('Clipboard blocked');
    }
  }, [tool.name, input]);

  const savePresetNow = useCallback(() => {
    const name = window.prompt('Preset name?', `Preset ${new Date().toLocaleTimeString()}`);
    if (name === null) return;
    savePreset(tool.name, name, input);
    setPresets(readPresets(tool.name));
    toast.success('Preset saved');
  }, [tool.name, input]);

  const removePreset = useCallback((id: string) => {
    deletePreset(tool.name, id);
    setPresets(readPresets(tool.name));
  }, [tool.name]);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-stretch justify-end bg-ink-900/40"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl h-full bg-white border-l border-cream-400 shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-cream-300 sticky top-0 bg-white/95 backdrop-blur z-10 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
              {tool.category}
            </div>
            <h2 className="font-serif text-xl text-ink-900 break-all">{tool.name}</h2>
            {tool.description && (
              <p className="text-xs text-ink-500 mt-1 leading-relaxed">{tool.description}</p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label={t('close')}
            className="shrink-0 w-8 h-8 rounded-full text-ink-500 hover:bg-cream-200 flex items-center justify-center text-lg"
          >
            ×
          </button>
        </div>

        <div className="px-6 py-5 grid grid-cols-1 xl:grid-cols-[1fr_280px] gap-6">
          {/* main column */}
          <div className="min-w-0">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* input + schema docs side-by-side */}
              <div>
                <h3 className="text-xs font-medium uppercase tracking-wider text-ink-500 mb-3">
                  {t('inputSection')}
                </h3>
                <SchemaForm
                  schema={tool.inputSchema}
                  value={input}
                  onChange={(v, ok) => { setInput(v); setValid(ok); }}
                />
                {missingRequired.length > 0 && (
                  <p className="mt-3 text-[11px] text-amber-700">
                    Required not yet filled: <code className="font-mono">{missingRequired.join(', ')}</code>
                  </p>
                )}
              </div>

              <div className="lg:border-l lg:border-cream-200 lg:pl-6">
                <h3 className="text-xs font-medium uppercase tracking-wider text-ink-500 mb-3">
                  Schema reference
                </h3>
                <SchemaDocPanel schema={tool.inputSchema} />
              </div>
            </div>

            {/* action row */}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Button onClick={run} loading={submitting} disabled={!valid}>
                {t('run')}
              </Button>
              <button
                onClick={() => { setInput({}); setResult(null); setError(null); setStatus(null); setDuration(null); }}
                className="text-xs text-ink-500 hover:text-ink-700 underline underline-offset-2"
              >
                {t('reset')}
              </button>
              <span className="mx-2 h-4 w-px bg-cream-300" aria-hidden />
              <SmallBtn onClick={() => setShowCurl((s) => !s)}>
                {showCurl ? 'Hide cURL' : 'Copy as cURL'}
              </SmallBtn>
              <SmallBtn onClick={copyShare}>Share link</SmallBtn>
              <SmallBtn onClick={savePresetNow}>Save preset</SmallBtn>
              {tool.requiresApproval && <Chip tone="warn">{t('approvalNote')}</Chip>}
            </div>

            {showCurl && (
              <div className="mt-3 bg-ink-900 text-cream-50 rounded-lg p-4 text-[11px] font-mono overflow-x-auto">
                <div className="flex items-center justify-between mb-2 text-cream-300">
                  <span className="uppercase tracking-wider text-[10px]">curl</span>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={redactCurl}
                      onChange={(e) => setRedactCurl(e.target.checked)}
                      className="accent-claude-orange"
                    />
                    <span>redact token</span>
                  </label>
                </div>
                <pre className="whitespace-pre-wrap break-all">{buildCurl({
                  origin: typeof window !== 'undefined' ? window.location.origin : '',
                  toolName: tool.name,
                  input,
                  token: getToken(),
                  redact: redactCurl,
                })}</pre>
                <div className="mt-2 text-right">
                  <button onClick={copyCurl} className="text-claude-orange hover:underline text-[11px]">
                    Copy to clipboard
                  </button>
                </div>
              </div>
            )}

            {/* presets */}
            {presets.length > 0 && (
              <div className="mt-5">
                <h3 className="text-xs font-medium uppercase tracking-wider text-ink-500 mb-2">Presets</h3>
                <div className="flex flex-wrap gap-2">
                  {presets.map((p) => (
                    <div key={p.id} className="inline-flex items-center gap-1 bg-cream-100 border border-cream-300 rounded-full pl-3 pr-1 py-1 text-xs">
                      <button
                        onClick={() => { setInput(p.input); toast.success(`Loaded "${p.name}"`); }}
                        className="text-ink-700 hover:text-claude-orange"
                        title={new Date(p.createdAt).toLocaleString()}
                      >
                        {p.name}
                      </button>
                      <button
                        onClick={() => removePreset(p.id)}
                        aria-label="Delete preset"
                        className="w-5 h-5 rounded-full text-ink-400 hover:bg-cream-300 hover:text-red-600 flex items-center justify-center"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* result panel */}
            {(result || error || status != null) && (
              <div className="mt-6">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-medium uppercase tracking-wider text-ink-500">
                    {t('resultSection')}
                  </h3>
                  <div className="flex items-center gap-2 text-[11px] text-ink-500">
                    {status != null && <StatusBadge status={status} />}
                    {duration != null && (
                      <span className="tabular-nums">{duration}ms</span>
                    )}
                    {result?.result?.creditsCharged != null && (
                      <span className="tabular-nums">{result.result.creditsCharged} cr</span>
                    )}
                    {result?.result?._cacheHit && (
                      <span className="text-emerald-700">{t('cacheHit')}</span>
                    )}
                  </div>
                </div>

                {error ? (
                  <div
                    className={[
                      'border rounded-lg p-4 text-sm whitespace-pre-wrap',
                      status != null && status >= 500
                        ? 'bg-red-50 border-red-200 text-red-700'
                        : 'bg-amber-50 border-amber-200 text-amber-800',
                    ].join(' ')}
                  >
                    {error}
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-1 mb-2">
                      <TabBtn active={tab === 'tree'} onClick={() => setTab('tree')}>Tree</TabBtn>
                      <TabBtn active={tab === 'raw'} onClick={() => setTab('raw')}>Raw JSON</TabBtn>
                    </div>
                    {tab === 'tree' ? (
                      <div className="bg-cream-50 border border-cream-300 rounded-lg p-4 overflow-auto max-h-[60vh]">
                        <JsonTree data={result} />
                      </div>
                    ) : (
                      <pre className="bg-cream-50 border border-cream-300 rounded-lg p-4 text-xs font-mono text-ink-800 overflow-x-auto whitespace-pre-wrap break-words max-h-[60vh]">
                        {JSON.stringify(result, null, 2)}
                      </pre>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* side rail: recent invocations */}
          <aside className="xl:border-l xl:border-cream-200 xl:pl-6">
            <h3 className="text-xs font-medium uppercase tracking-wider text-ink-500 mb-3">
              Recent (last hour)
            </h3>
            {history.length === 0 ? (
              <p className="text-[11px] text-ink-400 italic">
                No recent runs yet. Hit "{t('run')}" to start building history.
              </p>
            ) : (
              <ul className="space-y-2">
                {history.map((h) => (
                  <li key={h.ts} className="bg-cream-50 border border-cream-300 rounded-lg p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge status={h.status || (h.ok ? 200 : 0)} />
                      <span className="text-[10px] text-ink-400 tabular-nums">{h.durationMs}ms</span>
                    </div>
                    <div className="text-[10px] text-ink-500 mt-1 tabular-nums">
                      {new Date(h.ts).toLocaleTimeString()}
                    </div>
                    <button
                      onClick={() => { setInput(h.input); toast.success('Replayed inputs'); }}
                      className="mt-1 text-[11px] text-claude-orange hover:underline"
                    >
                      Replay →
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

function SmallBtn({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-[11px] px-2.5 py-1 bg-white border border-cream-400 rounded-md text-ink-700 hover:border-ink-300 hover:bg-cream-50 focus:outline-none focus-visible:shadow-ringClaude"
    >
      {children}
    </button>
  );
}

function TabBtn({ children, active, onClick }: { children: React.ReactNode; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'text-[11px] px-2.5 py-1 rounded-md border transition-colors',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300',
      ].join(' ')}
    >
      {children}
    </button>
  );
}
