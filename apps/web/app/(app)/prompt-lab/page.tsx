'use client';

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { VersionDiff, type DiffHunk, type DiffStats } from '@/components/prompt-lab/version-diff';

/**
 * /prompt-lab — 租户级 Prompt 库工作台
 *
 * 设计：
 *   - 左栏：prompt 列表（含分类过滤、搜索）
 *   - 右栏：选中条目的详情，三个 tab
 *       Versions  —— 全部版本，可编辑新版本、部署 / diff against
 *       Diff      —— 选两版本做并排 diff
 *       A/B       —— 跑一个 variantA vs variantB 的 sampleSize 实验
 *   - "Deploy" 把某 version 标 activeVersionId
 *
 * 风格沿 cream/ink/claude-orange，textarea 当编辑器（无 IDE）。
 */

type PromptEntry = {
  id: string;
  name: string;
  category: string;
  description: string | null;
  activeVersionId: string | null;
  versionCount: number;
  abTestCount: number;
  createdAt: string;
  updatedAt: string;
};

type Version = {
  id: string;
  version: number;
  content: string;
  metadata: any | null;
  createdBy: string;
  createdByName?: string;
  commitMessage?: string | null;
  createdAt: string;
  isActive: boolean;
};

type UsageStats = {
  calls7d: number;
  sparkline: { day: string; calls: number }[];
  lastCalledAt: string;
  p50Ms: number;
  p95Ms: number;
  errorRate: number;
  avgTokens: number;
  costPer1k: number;
  mode: 'synthetic';
};

type AbTest = {
  id: string;
  variantA: string;
  variantB: string;
  sampleSize: number;
  results: {
    winner: 'A' | 'B' | 'tie';
    avgA: number;
    avgB: number;
    aWin: number;
    bWin: number;
    tie: number;
    samples: number;
    tokenA: number;
    tokenB: number;
    runMode: string;
  } | null;
  status: string;
  startedAt: string;
  finishedAt: string | null;
};

type EntryDetail = PromptEntry & {
  versions: Version[];
  abTests: AbTest[];
};

async function authedFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json())?.detail ?? '';
    } catch {}
    throw new Error(detail || `HTTP ${res.status}`);
  }
  return res.json();
}

const CATEGORIES = ['general', 'agent', 'listing', 'review', 'support', 'sales', 'other'];

/**
 * Format an ISO timestamp as a short relative-time string ("3m", "2h", "5d", "Jan 4").
 * Falls back to a locale date for anything older than ~30 days.
 */
function formatRelativeTime(iso: string): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diffMs = Date.now() - then;
  const sec = Math.max(0, Math.floor(diffMs / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Extract unique `{{var_name}}` tokens from a template string, preserving order.
 * Whitespace inside the braces is tolerated.
 */
function extractVars(template: string): string[] {
  const re = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    const name = m[1];
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export default function PromptLabPage() {
  return (
    <Suspense
      fallback={
        <div className="p-12 text-ink-400 text-sm">Loading prompt-lab…</div>
      }
    >
      <PromptLabContent />
    </Suspense>
  );
}

function PromptLabContent() {
  const [entries, setEntries] = useState<PromptEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EntryDetail | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [tab, setTab] = useState<'versions' | 'diff' | 'ab' | 'use'>('versions');
  const [filter, setFilter] = useState({ category: '', q: '', tag: '' });
  const [showCreate, setShowCreate] = useState(false);

  // refresh both list + detail (after deploy / new version / etc.)
  const reloadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const params = new URLSearchParams();
      if (filter.category) params.set('category', filter.category);
      if (filter.q) params.set('q', filter.q);
      const list = await authedFetch<PromptEntry[]>(
        `/prompt-lab/prompts${params.toString() ? `?${params}` : ''}`,
      );
      // Client-side tag chip filter — backend treats description as freetext,
      // so a #tag is just an extra contains-check against name + description.
      const tagged = filter.tag
        ? list.filter((e) => {
            const t = filter.tag.toLowerCase();
            return (
              e.name.toLowerCase().includes(t) ||
              (e.description ?? '').toLowerCase().includes(t)
            );
          })
        : list;
      setEntries(tagged);
      if (!selectedId && tagged.length > 0) setSelectedId(tagged[0].id);
    } catch (e: any) {
      toast.error(`Failed to load: ${e?.message ?? 'unknown'}`);
    } finally {
      setLoadingList(false);
    }
  }, [filter.category, filter.q, filter.tag, selectedId]);

  const reloadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    try {
      const d = await authedFetch<EntryDetail>(`/prompt-lab/prompts/${id}`);
      setDetail(d);
    } catch (e: any) {
      toast.error(`Failed to load prompt: ${e?.message ?? 'unknown'}`);
      setDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (!getToken()) return;
    reloadList();
  }, [reloadList]);

  useEffect(() => {
    if (selectedId) reloadDetail(selectedId);
  }, [selectedId, reloadDetail]);

  const onCreated = useCallback(
    (id: string) => {
      setShowCreate(false);
      setSelectedId(id);
      reloadList();
    },
    [reloadList],
  );

  const onDeleted = useCallback(async () => {
    setSelectedId(null);
    setDetail(null);
    await reloadList();
  }, [reloadList]);

  return (
    <main className="px-6 sm:px-10 py-10 max-w-[1400px] mx-auto">
      {/* header */}
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Prompt Lab
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
            Prompt Library
          </h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-xl">
            Version control for your prompts. Diff revisions, deploy the active version, and
            run quick A/B tests before rolling out wide.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium"
        >
          + New prompt
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-6">
        {/* left list */}
        <section className="space-y-3">
          <div className="bg-white border border-cream-400 rounded-xl p-3 space-y-2">
            <input
              value={filter.q}
              onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))}
              placeholder="Search by name…"
              aria-label="Search prompts by name"
              className="w-full px-3 py-1.5 text-xs bg-cream-50 border border-cream-300 rounded-md focus:outline-none focus:border-claude-orange"
            />
            <select
              aria-label="Prompt category"
              value={filter.category}
              onChange={(e) => setFilter((f) => ({ ...f, category: e.target.value }))}
              className="w-full px-3 py-1.5 text-xs bg-cream-50 border border-cream-300 rounded-md focus:outline-none focus:border-claude-orange"
            >
              <option value="">All categories</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
                Tag
              </span>
              <input
                value={filter.tag}
                onChange={(e) => setFilter((f) => ({ ...f, tag: e.target.value }))}
                placeholder="#listing"
                aria-label="Tag"
                className="flex-1 px-2 py-1 text-xs bg-cream-50 border border-cream-300 rounded-md focus:outline-none focus:border-claude-orange"
              />
              {(filter.q || filter.category || filter.tag) && (
                <button
                  type="button"
                  onClick={() => setFilter({ q: '', category: '', tag: '' })}
                  className="text-[10px] text-ink-400 hover:text-claude-orange underline underline-offset-2"
                >
                  clear
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            {loadingList && entries.length === 0 && (
              <div className="text-xs text-ink-400 py-4 text-center">Loading…</div>
            )}
            {!loadingList && entries.length === 0 && (
              <div className="bg-white border border-cream-400 rounded-xl p-6 text-center space-y-3">
                <div className="mx-auto w-10 h-10 rounded-full bg-claude-orange/10 text-claude-orange flex items-center justify-center text-base font-serif">
                  {filter.q || filter.category || filter.tag ? '?' : '✦'}
                </div>
                {filter.q || filter.category || filter.tag ? (
                  <>
                    <div className="text-xs text-ink-700 font-medium">
                      No prompts match your filter
                    </div>
                    <div className="text-[11px] text-ink-500 leading-relaxed">
                      Try clearing the search, picking a different category, or removing the
                      tag.
                    </div>
                    <button
                      type="button"
                      onClick={() => setFilter({ q: '', category: '', tag: '' })}
                      className="text-[11px] text-claude-orange underline underline-offset-2"
                    >
                      Clear filters
                    </button>
                  </>
                ) : (
                  <>
                    <div className="text-xs text-ink-700 font-medium">
                      No prompts in your library yet
                    </div>
                    <div className="text-[11px] text-ink-500 leading-relaxed">
                      Start a prompt to version it, diff revisions, and run A/B tests before
                      shipping. Most teams seed the lab with a copywriting or support reply.
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowCreate(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium"
                    >
                      + Create first prompt
                    </button>
                  </>
                )}
              </div>
            )}
            {entries.map((e) => {
              const active = e.id === selectedId;
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => setSelectedId(e.id)}
                  className={`w-full text-left p-3 rounded-lg border transition-all ${
                    active
                      ? 'bg-white border-claude-300 shadow-soft'
                      : 'bg-cream-50 border-cream-300 hover:border-ink-200 hover:bg-white'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-serif text-sm text-ink-900 truncate">{e.name}</div>
                    <span className="text-[10px] uppercase tracking-eyebrow text-ink-400 shrink-0">
                      {e.category}
                    </span>
                  </div>
                  {e.description && (
                    <div className="mt-1 text-[11px] text-ink-500 line-clamp-2">
                      {e.description}
                    </div>
                  )}
                  <div className="mt-2 flex items-center gap-2 text-[10px] text-ink-400">
                    <span className="tabular-nums">{e.versionCount} versions</span>
                    {e.abTestCount > 0 && (
                      <>
                        <span>·</span>
                        <span className="tabular-nums">{e.abTestCount} A/B</span>
                      </>
                    )}
                    {e.activeVersionId && (
                      <span className="ml-auto inline-flex items-center gap-1 text-emerald-700">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        active
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* right detail */}
        <section className="min-w-0">
          {!selectedId && (
            <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center text-sm text-ink-400">
              Select a prompt from the list to see its versions and A/B history.
            </div>
          )}

          {selectedId && loadingDetail && !detail && (
            <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center text-sm text-ink-400">
              Loading…
            </div>
          )}

          {selectedId && detail && (
            <DetailPanel
              detail={detail}
              tab={tab}
              setTab={setTab}
              reloadDetail={() => reloadDetail(detail.id)}
              reloadList={reloadList}
              onDeleted={onDeleted}
            />
          )}
        </section>
      </div>

      {showCreate && (
        <CreateDialog onClose={() => setShowCreate(false)} onCreated={onCreated} />
      )}
    </main>
  );
}

/* ─────────────── Detail panel ─────────────── */

function DetailPanel({
  detail,
  tab,
  setTab,
  reloadDetail,
  reloadList,
  onDeleted,
}: {
  detail: EntryDetail;
  tab: 'versions' | 'diff' | 'ab' | 'use';
  setTab: (t: 'versions' | 'diff' | 'ab' | 'use') => void;
  reloadDetail: () => Promise<void>;
  reloadList: () => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const activeVersion = useMemo(
    () => detail.versions.find((v) => v.id === detail.activeVersionId) ?? detail.versions[0],
    [detail],
  );

  const onDeploy = useCallback(
    async (versionId: string) => {
      try {
        await authedFetch(`/prompt-lab/prompts/${detail.id}/deploy`, {
          method: 'POST',
          body: JSON.stringify({ versionId }),
        });
        toast.success('Deployed');
        await reloadDetail();
        await reloadList();
      } catch (e: any) {
        toast.error(`Deploy failed: ${e?.message ?? 'unknown'}`);
      }
    },
    [detail.id, reloadDetail, reloadList],
  );

  const onDelete = useCallback(async () => {
    if (!window.confirm(`Delete "${detail.name}" and all its versions?`)) return;
    try {
      await authedFetch(`/prompt-lab/prompts/${detail.id}`, { method: 'DELETE' });
      toast.success('Deleted');
      await onDeleted();
    } catch (e: any) {
      toast.error(`Delete failed: ${e?.message ?? 'unknown'}`);
    }
  }, [detail.id, detail.name, onDeleted]);

  return (
    <div className="bg-white border border-cream-400 rounded-2xl">
      {/* sticky header — deployment badge stays visible as user scrolls long version lists */}
      <div className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-cream-200 rounded-t-2xl">
        <div className="px-6 py-4 flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-serif text-xl text-ink-900 truncate">{detail.name}</h2>
              <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 bg-cream-100 border border-cream-300 rounded-full px-2 py-0.5">
                {detail.category}
              </span>
              {activeVersion ? (
                <span
                  title={`v${activeVersion.version} is currently live`}
                  className="text-[10px] uppercase tracking-eyebrow text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5 inline-flex items-center gap-1"
                >
                  <span className="relative inline-flex">
                    <span className="absolute inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400 opacity-75 animate-ping" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500" />
                  </span>
                  Live · v{activeVersion.version}
                </span>
              ) : (
                <span className="text-[10px] uppercase tracking-eyebrow text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 inline-flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                  Not deployed
                </span>
              )}
            </div>
            {detail.description && (
              <p className="mt-1.5 text-xs text-ink-500 leading-relaxed">{detail.description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onDelete}
            className="text-[11px] text-ink-400 hover:text-rose-600 underline underline-offset-2"
          >
            Delete prompt
          </button>
        </div>

        {/* tabs */}
        <div className="px-6 flex gap-1">
          <Tab name="Versions" active={tab === 'versions'} onClick={() => setTab('versions')} count={detail.versions.length} />
          <Tab name="Diff" active={tab === 'diff'} onClick={() => setTab('diff')} />
          <Tab name="A/B test" active={tab === 'ab'} onClick={() => setTab('ab')} count={detail.abTests.length} />
          <Tab name="Use it" active={tab === 'use'} onClick={() => setTab('use')} />
        </div>
      </div>

      {/* body — grid so we can park a usage-stats side panel on the right */}
      <div className="p-6 grid grid-cols-1 xl:grid-cols-[1fr_260px] gap-6">
        <div className="min-w-0">
          {tab === 'versions' && (
            <VersionsTab detail={detail} onDeploy={onDeploy} reloadDetail={reloadDetail} />
          )}
          {tab === 'diff' && <DiffTab detail={detail} />}
          {tab === 'ab' && (
            <AbTab detail={detail} reloadDetail={reloadDetail} activeContent={activeVersion?.content ?? ''} />
          )}
          {tab === 'use' && <UsageTab detail={detail} activeContent={activeVersion?.content ?? ''} />}
        </div>
        <aside className="hidden xl:block">
          <UsageStatsPanel promptId={detail.id} />
        </aside>
      </div>
    </div>
  );
}

function Tab({
  name,
  active,
  onClick,
  count,
}: {
  name: string;
  active: boolean;
  onClick: () => void;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative px-4 py-3 text-xs font-medium transition-colors ${
        active ? 'text-ink-900' : 'text-ink-500 hover:text-ink-700'
      }`}
    >
      <span>{name}</span>
      {typeof count === 'number' && (
        <span
          className={`ml-1.5 text-[10px] tabular-nums px-1.5 py-0.5 rounded-full ${
            active ? 'bg-claude-orange/15 text-claude-orange' : 'bg-cream-200 text-ink-500'
          }`}
        >
          {count}
        </span>
      )}
      {active && (
        <span
          aria-hidden
          className="absolute bottom-0 inset-x-3 h-[2px] rounded-full bg-claude-orange"
        />
      )}
    </button>
  );
}

/* ─────────────── Versions tab ─────────────── */

function VersionsTab({
  detail,
  onDeploy,
  reloadDetail,
}: {
  detail: EntryDetail;
  onDeploy: (versionId: string) => Promise<void>;
  reloadDetail: () => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [autodeploy, setAutodeploy] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(
    detail.activeVersionId ?? detail.versions[0]?.id ?? null,
  );

  const variables = useMemo(() => extractVars(draft), [draft]);

  const onSave = useCallback(async () => {
    if (!draft.trim()) {
      toast.error('Content cannot be empty');
      return;
    }
    setBusy(true);
    try {
      await authedFetch(`/prompt-lab/prompts/${detail.id}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          content: draft,
          deploy: autodeploy,
          commitMessage: commitMessage.trim() || undefined,
        }),
      });
      toast.success(`Saved${autodeploy ? ' & deployed' : ''}`);
      setDraft('');
      setCommitMessage('');
      await reloadDetail();
    } catch (e: any) {
      toast.error(`Save failed: ${e?.message ?? 'unknown'}`);
    } finally {
      setBusy(false);
    }
  }, [draft, autodeploy, commitMessage, detail.id, reloadDetail]);

  // Cmd/Ctrl+S — save current draft as new version (Pezzo / Latitude muscle memory).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isSave = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's';
      if (isSave && draft.trim()) {
        e.preventDefault();
        onSave();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [draft, onSave]);

  const onCopyFromVersion = useCallback((content: string) => {
    setDraft(content);
    toast.info('Copied to editor');
  }, []);

  const onRollback = useCallback(
    async (v: Version) => {
      if (
        !window.confirm(
          `Roll back to v${v.version}? This deploys v${v.version} as the live version.`,
        )
      )
        return;
      try {
        await onDeploy(v.id);
        toast.success(`Rolled back to v${v.version}`);
      } catch (e: any) {
        toast.error(`Rollback failed: ${e?.message ?? 'unknown'}`);
      }
    },
    [onDeploy],
  );

  return (
    <div className="space-y-6">
      {/* editor */}
      <div className="bg-cream-50 border border-cream-300 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
            New version
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[10px] text-ink-400 hidden sm:inline">
              <kbd className="px-1 py-0.5 bg-white border border-cream-300 rounded text-[9px] font-mono">
                ⌘S
              </kbd>{' '}
              save
            </span>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={autodeploy}
                onChange={(e) => setAutodeploy(e.target.checked)}
                className="accent-claude-orange"
              />
              Deploy after save
            </label>
          </div>
        </div>
        <TemplateEditor
          value={draft}
          onChange={setDraft}
          placeholder="Write the new prompt content here…  Use {{variables}} for template slots."
        />
        {variables.length > 0 && (
          <div className="mt-2 flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
              Variables
            </span>
            {variables.map((v) => (
              <span
                key={v}
                className="text-[10px] font-mono px-1.5 py-0.5 bg-claude-orange/10 text-claude-orange border border-claude-orange/30 rounded-md"
              >
                {`{{${v}}}`}
              </span>
            ))}
            <button
              type="button"
              onClick={() => {
                const next = draft + (draft.endsWith('\n') || draft === '' ? '' : '\n') + '{{new_var}}';
                setDraft(next);
              }}
              className="text-[10px] text-ink-400 hover:text-claude-orange underline underline-offset-2"
            >
              + insert variable
            </button>
          </div>
        )}
        <input
          value={commitMessage}
          onChange={(e) => setCommitMessage(e.target.value)}
          placeholder="Commit message (optional): why this revision?"
          className="mt-3 w-full px-3 py-1.5 bg-white border border-cream-300 rounded-md text-xs focus:outline-none focus:border-claude-orange"
        />
        <div className="mt-2 flex items-center justify-between text-[10px] text-ink-400">
          <span>{draft.length} chars · ~{Math.ceil(draft.length / 4)} tokens</span>
          <button
            type="button"
            disabled={busy || !draft.trim()}
            onClick={onSave}
            className="px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save version →'}
          </button>
        </div>
      </div>

      {/* version list */}
      <div className="space-y-2">
        <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium px-1">
          History ({detail.versions.length})
        </div>
        {detail.versions.length === 0 && (
          <div className="text-xs text-ink-400 p-4 border border-dashed border-cream-300 rounded-md">
            No versions saved yet.
          </div>
        )}
        {detail.versions.map((v, idx) => {
          const expanded = expandedId === v.id;
          // Treat any non-active, non-newest entry as a rollback candidate so
          // users can revert to a known-good baseline without hunting menus.
          const isHistorical = !v.isActive && idx > 0;
          return (
            <div
              key={v.id}
              className={`border rounded-xl transition-colors ${
                v.isActive ? 'border-emerald-200 bg-emerald-50/40' : 'border-cream-300 bg-white'
              }`}
            >
              <div className="px-4 py-3 flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : v.id)}
                  className="text-xs font-mono text-ink-700"
                >
                  {expanded ? '▾' : '▸'} v{v.version}
                </button>
                <span className="text-[11px] text-ink-500 tabular-nums">
                  {formatRelativeTime(v.createdAt)}
                </span>
                <span
                  className="text-[11px] text-ink-400 truncate max-w-[8rem]"
                  title={`Saved by ${v.createdByName ?? v.createdBy}`}
                >
                  · by {v.createdByName ?? v.createdBy.slice(0, 8)}
                </span>
                {v.isActive && (
                  <span className="text-[10px] uppercase tracking-eyebrow text-emerald-700 bg-emerald-100 border border-emerald-200 rounded-full px-2 py-0.5 inline-flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Active
                  </span>
                )}
                <div className="ml-auto flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onCopyFromVersion(v.content)}
                    className="text-[11px] text-ink-500 hover:text-claude-orange underline underline-offset-2"
                  >
                    Edit copy
                  </button>
                  {isHistorical && (
                    <button
                      type="button"
                      onClick={() => onRollback(v)}
                      title={`Roll back: redeploy v${v.version}`}
                      className="px-2.5 py-1 border border-amber-300 text-amber-800 hover:bg-amber-50 text-[11px] rounded-md font-medium"
                    >
                      ↩ Rollback to v{v.version}
                    </button>
                  )}
                  {!v.isActive && !isHistorical && (
                    <button
                      type="button"
                      onClick={() => onDeploy(v.id)}
                      className="px-2.5 py-1 bg-ink-900 hover:bg-ink-800 text-cream-50 text-[11px] rounded-md font-medium"
                    >
                      Deploy
                    </button>
                  )}
                </div>
              </div>
              {v.commitMessage && (
                <div className="px-4 pb-2 -mt-1 text-[11px] text-ink-600 italic">
                  “{v.commitMessage}”
                </div>
              )}
              {expanded && (
                <pre className="px-4 pb-4 text-xs font-mono whitespace-pre-wrap break-words text-ink-800 max-h-72 overflow-auto">
                  {v.content}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─────────────── Diff tab ─────────────── */

function DiffTab({ detail }: { detail: EntryDetail }) {
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [hunks, setHunks] = useState<DiffHunk[] | null>(null);
  const [stats, setStats] = useState<DiffStats | null>(null);
  const [loading, setLoading] = useState(false);

  // default selection: prev vs current (if at least 2 versions)
  useEffect(() => {
    if (!fromId && !toId && detail.versions.length >= 2) {
      // versions are ordered desc by version
      setFromId(detail.versions[1].id);
      setToId(detail.versions[0].id);
    } else if (!toId && detail.versions[0]) {
      setToId(detail.versions[0].id);
    }
  }, [detail.versions, fromId, toId]);

  const from = useMemo(() => detail.versions.find((v) => v.id === fromId) ?? null, [detail.versions, fromId]);
  const to = useMemo(() => detail.versions.find((v) => v.id === toId) ?? null, [detail.versions, toId]);

  useEffect(() => {
    if (!from || !to || from.id === to.id) {
      setHunks(null);
      setStats(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    authedFetch<{ hunks: DiffHunk[]; stats: DiffStats }>(
      `/prompt-lab/prompts/${detail.id}/diff?from=${from.id}&to=${to.id}`,
    )
      .then((data) => {
        if (cancelled) return;
        setHunks(data.hunks);
        setStats(data.stats);
      })
      .catch((e) => {
        if (cancelled) return;
        toast.error(`Diff failed: ${e?.message ?? 'unknown'}`);
        setHunks(null);
        setStats(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [from, to, detail.id]);

  if (detail.versions.length < 2) {
    return (
      <div className="text-sm text-ink-400 p-6 text-center border border-dashed border-cream-300 rounded-md">
        Need at least 2 versions to diff. Save another version first.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap text-xs">
        <VersionPicker label="From" versions={detail.versions} value={fromId} onChange={setFromId} />
        <span className="text-ink-400">→</span>
        <VersionPicker label="To" versions={detail.versions} value={toId} onChange={setToId} />
        {loading && <span className="text-ink-400">Computing diff…</span>}
      </div>

      {from && to && from.id !== to.id ? (
        <VersionDiff
          from={{ version: from.version, content: from.content, createdAt: from.createdAt }}
          to={{ version: to.version, content: to.content, createdAt: to.createdAt }}
          hunks={hunks ?? undefined}
          stats={stats ?? undefined}
        />
      ) : (
        <div className="text-sm text-ink-400 p-6 text-center border border-dashed border-cream-300 rounded-md">
          Pick two different versions to compare.
        </div>
      )}
    </div>
  );
}

function VersionPicker({
  label,
  versions,
  value,
  onChange,
}: {
  label: string;
  versions: Version[];
  value: string | null;
  onChange: (id: string) => void;
}) {
  return (
    <label className="inline-flex items-center gap-2">
      <span className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">{label}</span>
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        className="px-2 py-1 bg-white border border-cream-300 rounded-md text-xs focus:outline-none focus:border-claude-orange"
      >
        {versions.map((v) => (
          <option key={v.id} value={v.id}>
            v{v.version}
            {v.isActive ? ' (active)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ─────────────── A/B tab ─────────────── */

function AbTab({
  detail,
  reloadDetail,
  activeContent,
}: {
  detail: EntryDetail;
  reloadDetail: () => Promise<void>;
  activeContent: string;
}) {
  const [variantA, setVariantA] = useState(activeContent);
  const [variantB, setVariantB] = useState('');
  const [sampleSize, setSampleSize] = useState(20);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!variantA && activeContent) setVariantA(activeContent);
  }, [activeContent, variantA]);

  const onRun = useCallback(async () => {
    if (!variantA.trim() || !variantB.trim()) {
      toast.error('Both variants required');
      return;
    }
    setRunning(true);
    try {
      await authedFetch(`/prompt-lab/prompts/${detail.id}/ab-test`, {
        method: 'POST',
        body: JSON.stringify({ variantA, variantB, sampleSize }),
      });
      toast.success('A/B test completed');
      setVariantB('');
      await reloadDetail();
    } catch (e: any) {
      toast.error(`A/B failed: ${e?.message ?? 'unknown'}`);
    } finally {
      setRunning(false);
    }
  }, [variantA, variantB, sampleSize, detail.id, reloadDetail]);

  // Cmd/Ctrl+Enter — run the test from the editor.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isRun = (e.metaKey || e.ctrlKey) && e.key === 'Enter';
      if (isRun && variantA.trim() && variantB.trim() && !running) {
        e.preventDefault();
        onRun();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [variantA, variantB, running, onRun]);

  return (
    <div className="space-y-6">
      {/* runner */}
      <div className="bg-cream-50 border border-cream-300 rounded-xl p-4 space-y-3">
        <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
          New A/B test
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <VariantBox label="Variant A" value={variantA} onChange={setVariantA} tone="a" />
          <VariantBox label="Variant B" value={variantB} onChange={setVariantB} tone="b" />
        </div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <label className="inline-flex items-center gap-2 text-xs text-ink-600">
            <span className="uppercase tracking-eyebrow text-[10px] text-ink-400 font-medium">
              Sample size
            </span>
            <input
              type="number"
              min={2}
              max={1000}
              value={sampleSize}
              onChange={(e) => setSampleSize(Number(e.target.value) || 20)}
              className="w-20 px-2 py-1 bg-white border border-cream-300 rounded-md text-xs tabular-nums focus:outline-none focus:border-claude-orange"
            />
          </label>
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-ink-400 hidden sm:inline">
              <kbd className="px-1 py-0.5 bg-white border border-cream-300 rounded text-[9px] font-mono">
                ⌘↵
              </kbd>{' '}
              test
            </span>
            <button
              type="button"
              onClick={onRun}
              disabled={running || !variantA.trim() || !variantB.trim()}
              className="px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50"
            >
              {running ? 'Running…' : 'Run A/B test →'}
            </button>
          </div>
        </div>
      </div>

      {/* history */}
      <div className="space-y-2">
        <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium px-1">
          History ({detail.abTests.length})
        </div>
        {detail.abTests.length === 0 && (
          <div className="text-xs text-ink-400 p-4 border border-dashed border-cream-300 rounded-md">
            No tests yet — run one above.
          </div>
        )}
        {detail.abTests.map((t) => (
          <AbResultCard key={t.id} test={t} />
        ))}
      </div>
    </div>
  );
}

function VariantBox({
  label,
  value,
  onChange,
  tone,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  tone: 'a' | 'b';
}) {
  const ring = tone === 'a' ? 'focus:border-claude-orange' : 'focus:border-ink-500';
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
          {label}
        </span>
        <span className="text-[10px] text-ink-400 tabular-nums">
          {value.length} chars · ~{Math.ceil(value.length / 4)} tokens
        </span>
      </div>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={8}
        className={`w-full px-3 py-2 bg-white border border-cream-300 rounded-md text-xs font-mono focus:outline-none resize-y ${ring}`}
        placeholder={tone === 'a' ? 'Baseline prompt' : 'Challenger prompt'}
      />
    </div>
  );
}

function AbResultCard({ test }: { test: AbTest }) {
  const r = test.results;
  return (
    <div className="border border-cream-300 rounded-xl bg-white">
      <div className="px-4 py-3 border-b border-cream-200 flex items-center justify-between flex-wrap gap-2">
        <div className="text-xs text-ink-700">
          <span className="font-mono">{test.id.slice(0, 8)}</span>
          <span className="text-ink-400 ml-2">{new Date(test.startedAt).toLocaleString()}</span>
        </div>
        <div className="text-[11px] inline-flex items-center gap-2">
          <Badge tone={test.status === 'completed' ? 'success' : 'muted'}>{test.status}</Badge>
          {r && (
            <Badge
              tone={r.winner === 'tie' ? 'muted' : r.winner === 'A' ? 'orange' : 'ink'}
            >
              Winner: {r.winner}
            </Badge>
          )}
        </div>
      </div>
      <div className="px-4 py-3 grid grid-cols-2 gap-3 text-xs">
        <div className="space-y-1">
          <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium">
            Variant A
          </div>
          <pre className="font-mono text-ink-700 bg-cream-50 border border-cream-200 rounded-md p-2 max-h-24 overflow-auto whitespace-pre-wrap break-words">
            {test.variantA}
          </pre>
        </div>
        <div className="space-y-1">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-600 font-medium">
            Variant B
          </div>
          <pre className="font-mono text-ink-700 bg-cream-50 border border-cream-200 rounded-md p-2 max-h-24 overflow-auto whitespace-pre-wrap break-words">
            {test.variantB}
          </pre>
        </div>
      </div>
      {r && (
        <div className="px-4 pb-4 grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
          <Metric label="Avg score A" value={r.avgA.toFixed(3)} tone="orange" />
          <Metric label="Avg score B" value={r.avgB.toFixed(3)} tone="ink" />
          <Metric label="A wins" value={`${r.aWin}/${r.samples}`} />
          <Metric label="B wins" value={`${r.bWin}/${r.samples}`} />
          <Metric label="Tokens A" value={String(r.tokenA)} />
          <Metric label="Tokens B" value={String(r.tokenB)} />
          <Metric label="Ties" value={String(r.tie)} />
          <Metric label="Mode" value={r.runMode} />
        </div>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  tone?: 'neutral' | 'orange' | 'ink';
}) {
  const color =
    tone === 'orange'
      ? 'text-claude-orange'
      : tone === 'ink'
        ? 'text-ink-800'
        : 'text-ink-700';
  return (
    <div className="bg-cream-50 border border-cream-200 rounded-md px-2 py-1.5">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
        {label}
      </div>
      <div className={`text-sm font-medium tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

function Badge({ tone, children }: { tone: 'success' | 'muted' | 'orange' | 'ink'; children: ReactNode }) {
  const cls =
    tone === 'success'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : tone === 'orange'
        ? 'bg-claude-50 text-claude-orange border-claude-200'
        : tone === 'ink'
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : 'bg-cream-100 text-ink-500 border-cream-300';
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] uppercase tracking-eyebrow font-medium border rounded-full ${cls}`}>
      {children}
    </span>
  );
}

/* ─────────────── Create dialog ─────────────── */

function CreateDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [form, setForm] = useState({
    name: '',
    category: 'general',
    description: '',
    initialContent: '',
  });
  const [busy, setBusy] = useState(false);

  const onSubmit = useCallback(async () => {
    if (!form.name.trim()) {
      toast.error('Name is required');
      return;
    }
    setBusy(true);
    try {
      const created = await authedFetch<{ id: string }>(`/prompt-lab/prompts`, {
        method: 'POST',
        body: JSON.stringify({
          name: form.name.trim(),
          category: form.category,
          description: form.description.trim() || undefined,
          initialContent: form.initialContent.trim() || undefined,
        }),
      });
      toast.success('Prompt created');
      onCreated(created.id);
    } catch (e: any) {
      toast.error(`Create failed: ${e?.message ?? 'unknown'}`);
    } finally {
      setBusy(false);
    }
  }, [form, onCreated]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-ink-900/40 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-cream-400 rounded-2xl shadow-lift p-6 w-full max-w-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <h3 className="font-serif text-lg text-ink-900">New prompt</h3>
          <button
            type="button"
            onClick={onClose}
            className="text-ink-400 hover:text-ink-700 text-lg leading-none"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="space-y-3">
          <Field label="Name">
            <input
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. listing-title-v3"
              className="w-full px-3 py-1.5 bg-cream-50 border border-cream-300 rounded-md text-xs focus:outline-none focus:border-claude-orange"
            />
          </Field>
          <Field label="Category">
            <select
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              className="w-full px-3 py-1.5 bg-cream-50 border border-cream-300 rounded-md text-xs focus:outline-none focus:border-claude-orange"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Description (optional)">
            <input
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="What's this prompt for?"
              className="w-full px-3 py-1.5 bg-cream-50 border border-cream-300 rounded-md text-xs focus:outline-none focus:border-claude-orange"
            />
          </Field>
          <Field label="Initial content (optional)">
            <textarea
              value={form.initialContent}
              onChange={(e) => setForm((f) => ({ ...f, initialContent: e.target.value }))}
              rows={6}
              placeholder="If provided, saved as v1 and deployed immediately."
              className="w-full px-3 py-2 bg-cream-50 border border-cream-300 rounded-md text-xs font-mono focus:outline-none focus:border-claude-orange resize-y"
            />
          </Field>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs text-ink-600 hover:text-ink-900"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !form.name.trim()}
            onClick={onSubmit}
            className="px-4 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50"
          >
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium block mb-1">
        {label}
      </span>
      {children}
    </label>
  );
}

/* ─────────────── Template editor — textarea w/ live var hints ─────────────── */

function TemplateEditor({
  value,
  onChange,
  placeholder,
  rows = 12,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <div className="w-full">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        placeholder={placeholder}
        className="w-full px-3 py-2 bg-white border border-cream-300 rounded-md text-xs font-mono text-ink-800 focus:outline-none focus:border-claude-orange focus:ring-1 focus:ring-claude-orange/30 resize-y"
      />
      <div className="mt-1 flex items-center justify-between text-[10px] text-ink-400 tabular-nums">
        <span>{value.length} chars · ~{Math.ceil(value.length / 4)} tokens</span>
        <span>Cmd/Ctrl+Enter to save</span>
      </div>
    </div>
  );
}

/* ─────────────── "Use it" tab — copy-friendly snippets ─────────────── */

function UsageTab({
  detail,
  activeContent,
}: {
  detail: EntryDetail;
  activeContent: string;
}) {
  const promptText = activeContent || '';
  const escaped = useMemo(
    () => promptText.replace(/\\/g, '\\\\').replace(/`/g, '\\`'),
    [promptText],
  );

  const curlSnippet = useMemo(
    () =>
      `curl -X POST https://api.anthropic.com/v1/messages \\\n  -H "x-api-key: $ANTHROPIC_API_KEY" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "content-type: application/json" \\\n  -d '{\n    "model": "claude-3-5-sonnet-latest",\n    "max_tokens": 1024,\n    "messages": [{"role":"user","content": ${JSON.stringify(promptText)}}]\n  }'`,
    [promptText],
  );

  const tsSnippet = useMemo(
    () =>
      `import Anthropic from "@anthropic-ai/sdk";\n\nconst client = new Anthropic();\nconst prompt = \`${escaped}\`;\n\nconst resp = await client.messages.create({\n  model: "claude-3-5-sonnet-latest",\n  max_tokens: 1024,\n  messages: [{ role: "user", content: prompt }],\n});`,
    [escaped],
  );

  const pySnippet = useMemo(
    () =>
      `from anthropic import Anthropic\n\nclient = Anthropic()\nprompt = """${promptText.replace(/"""/g, '\\"\\"\\"')}"""\n\nresp = client.messages.create(\n    model="claude-3-5-sonnet-latest",\n    max_tokens=1024,\n    messages=[{"role": "user", "content": prompt}],\n)`,
    [promptText],
  );

  return (
    <div className="space-y-4">
      <div>
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium mb-1">
          Prompt — {detail.name}
        </div>
        <p className="text-xs text-ink-500">
          Drop the active version into your client. Examples below assume an Anthropic key in env.
        </p>
      </div>

      <Snippet label="Raw prompt" code={promptText} />
      <Snippet label="cURL" code={curlSnippet} />
      <Snippet label="TypeScript (Anthropic SDK)" code={tsSnippet} />
      <Snippet label="Python (Anthropic SDK)" code={pySnippet} />
    </div>
  );
}

function Snippet({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const onCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Copy failed');
    }
  }, [code]);
  return (
    <div className="border border-cream-200 rounded-md bg-cream-50 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-cream-200 bg-cream-100">
        <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
          {label}
        </span>
        <button
          type="button"
          onClick={onCopy}
          className="text-[10px] uppercase tracking-eyebrow font-medium text-claude-orange hover:text-ink-800"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-3 text-[11px] leading-relaxed text-ink-800 whitespace-pre-wrap break-words font-mono">
        {code || <span className="text-ink-400">(empty)</span>}
      </pre>
    </div>
  );
}

/* ─────────────── Usage stats side panel ─────────────── */

function UsageStatsPanel({ promptId }: { promptId: string }) {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    authedFetch<UsageStats>(`/prompt-lab/prompts/${promptId}/stats`)
      .then((s) => {
        if (!cancelled) setStats(s);
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message ?? 'failed');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [promptId]);

  if (loading) {
    return (
      <div className="border border-cream-200 rounded-md p-3 bg-cream-50">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
          Usage (7d)
        </div>
        <div className="mt-2 text-xs text-ink-400">Loading…</div>
      </div>
    );
  }

  if (error || !stats) {
    return (
      <div className="border border-cream-200 rounded-md p-3 bg-cream-50">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
          Usage (7d)
        </div>
        <div className="mt-2 text-xs text-ink-400">{error ?? 'No stats'}</div>
      </div>
    );
  }

  const max = Math.max(1, ...stats.sparkline.map((p) => p.calls));

  return (
    <div className="border border-cream-200 rounded-md p-3 bg-cream-50 space-y-3">
      <div>
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
          Usage (7d)
        </div>
        <div className="mt-1 text-lg font-medium tabular-nums text-ink-800">
          {stats.calls7d.toLocaleString()}
        </div>
        <div className="text-[10px] text-ink-400">calls</div>
      </div>

      <div className="flex items-end gap-1 h-12">
        {stats.sparkline.map((p) => (
          <div
            key={p.day}
            title={`${p.day}: ${p.calls}`}
            className="flex-1 bg-claude-200 rounded-sm"
            style={{ height: `${Math.max(4, (p.calls / max) * 100)}%` }}
          />
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Metric label="p50" value={`${stats.p50Ms}ms`} />
        <Metric label="p95" value={`${stats.p95Ms}ms`} tone="orange" />
        <Metric label="Err" value={`${(stats.errorRate * 100).toFixed(1)}%`} />
        <Metric label="Tok" value={`${stats.avgTokens}`} />
      </div>

      <div className="text-[10px] text-ink-400">
        Last call: {new Date(stats.lastCalledAt).toLocaleString()}
      </div>
    </div>
  );
}
