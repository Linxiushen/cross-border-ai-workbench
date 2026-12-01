'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getToken, request } from '@/lib/api';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { LoadError } from '@/components/ui/load-error';
import { toast } from '@/components/ui/toast';

/* ────────────────────────────────────────────────────────────────────────
 * Scalar-style API reference page (read-only)
 *
 * 设计目标:
 *   - 无新依赖:vanilla React + Tailwind tokens(cream/ink/claude-orange)
 *   - 三栏布局:左侧 tag 树 / 中间 operation 卡片瀑布 / 右侧 schema 详情(折叠)
 *   - 数据源优先级:
 *       1) admin-only:/api/v1/admin/api-docs-json  —— 走 JwtAuthGuard + AdminGuard
 *       2) 兜底:/api/docs-json —— SwaggerModule 默认无鉴权(非生产)
 *
 * 渲染要点:
 *   - HTTP method tint(GET 蓝 / POST 绿 / PUT 琥珀 / DELETE 红)
 *   - 路径参数 & query 参数表
 *   - request body schema(预览 + JSON snippet)
 *   - response schema(默认折叠)
 *   - 顶栏搜索:实时过滤 path/summary/tag
 *   - URL hash 同步:点 operation → 锚定 #op-<method>-<path-hash>
 * ────────────────────────────────────────────────────────────────────── */

type Method = 'get' | 'post' | 'put' | 'delete' | 'patch' | 'options' | 'head' | 'trace';

interface OpenApiDoc {
  openapi?: string;
  info?: { title?: string; version?: string; description?: string };
  paths?: Record<string, Record<Method, OpenApiOperation>>;
  components?: { schemas?: Record<string, any>; securitySchemes?: Record<string, any> };
  tags?: Array<{ name: string; description?: string }>;
  servers?: Array<{ url: string; description?: string }>;
}

interface OpenApiOperation {
  tags?: string[];
  summary?: string;
  description?: string;
  operationId?: string;
  parameters?: Array<{
    name: string;
    in: 'query' | 'path' | 'header' | 'cookie';
    required?: boolean;
    description?: string;
    schema?: any;
  }>;
  requestBody?: { description?: string; required?: boolean; content?: Record<string, { schema?: any }> };
  responses?: Record<string, { description?: string; content?: Record<string, { schema?: any }> }>;
  security?: any[];
  deprecated?: boolean;
}

interface NormalizedOperation {
  id: string;            // e.g. get-notifications
  method: Method;
  path: string;
  rawPath: string;
  op: OpenApiOperation;
  tag: string;
  hash: string;
}

const METHOD_TINT: Record<Method, { bg: string; text: string; border: string; ring: string }> = {
  get:     { bg: 'bg-sky-50',     text: 'text-sky-700',     border: 'border-sky-200',     ring: 'ring-sky-200' },
  post:    { bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', ring: 'ring-emerald-200' },
  put:     { bg: 'bg-amber-50',   text: 'text-amber-700',   border: 'border-amber-200',   ring: 'ring-amber-200' },
  patch:   { bg: 'bg-violet-50',  text: 'text-violet-700',  border: 'border-violet-200',  ring: 'ring-violet-200' },
  delete:  { bg: 'bg-red-50',     text: 'text-red-700',     border: 'border-red-200',     ring: 'ring-red-200' },
  options: { bg: 'bg-cream-200',  text: 'text-ink-600',     border: 'border-cream-400',   ring: 'ring-cream-400' },
  head:    { bg: 'bg-cream-200',  text: 'text-ink-600',     border: 'border-cream-400',   ring: 'ring-cream-400' },
  trace:   { bg: 'bg-cream-200',  text: 'text-ink-600',     border: 'border-cream-400',   ring: 'ring-cream-400' },
};

const HTTP_METHODS: Method[] = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'];

function makeHash(method: string, path: string): string {
  const safe = path.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `op-${method}-${safe}`;
}

function parseSpec(value: unknown): OpenApiDoc {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('OpenAPI 响应格式无效');
  }
  return value as OpenApiDoc;
}

async function fetchSpec(signal: AbortSignal): Promise<OpenApiDoc> {
  const token = getToken();
  // 先尝试 admin 路径(带 token);失败则降级公共 /api/docs-json
  try {
    if (token) {
      const doc = await request<OpenApiDoc>('/admin/api-docs-json', { cache: 'no-store', signal });
      return parseSpec(doc);
    }
  } catch (error) {
    if (isAbortError(error)) throw error;
  }
  try {
    const response = await fetch('/api/docs-json', { cache: 'no-store', signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseSpec(await response.json());
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error('OpenAPI 文档端点当前不可用');
  }
}

export default function ApiDocsPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [doc, setDoc] = useState<OpenApiDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [methodFilter, setMethodFilter] = useState<Method | 'all'>('all');
  const [collapsedTags, setCollapsedTags] = useState<Record<string, boolean>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const loadRequests = useRef(createLatestRequestGuard());

  const load = useCallback(async (showSkeleton: boolean) => {
    const ticket = loadRequests.current.begin();
    setLoadError(null);
    if (showSkeleton) setLoading(true);
    else setRefreshing(true);
    try {
      const nextDoc = await fetchSpec(ticket.signal);
      if (loadRequests.current.isCurrent(ticket)) setDoc(nextDoc);
    } catch (error) {
      if (loadRequests.current.isCurrent(ticket) && !isAbortError(error)) {
        const message = error instanceof Error ? error.message : String(error);
        setLoadError(message);
        toast.error(`加载 OpenAPI 失败: ${message}`);
      }
    } finally {
      if (loadRequests.current.isCurrent(ticket)) {
        setLoading(false);
        setRefreshing(false);
      }
      loadRequests.current.finish(ticket);
    }
  }, []);

  useEffect(() => {
    void load(true);
    return () => loadRequests.current.cancel();
  }, [load]);

  /* ── normalize: paths × methods → flat ops ── */
  const operations = useMemo<NormalizedOperation[]>(() => {
    if (!doc?.paths) return [];
    const out: NormalizedOperation[] = [];
    for (const [path, methods] of Object.entries(doc.paths)) {
      if (!methods) continue;
      for (const m of HTTP_METHODS) {
        const op = (methods as any)[m] as OpenApiOperation | undefined;
        if (!op) continue;
        const tag = op.tags?.[0] || 'default';
        const hash = makeHash(m, path);
        out.push({
          id: op.operationId || `${m}-${path}`,
          method: m,
          path,
          rawPath: path,
          op,
          tag,
          hash,
        });
      }
    }
    out.sort((a, b) => {
      if (a.tag !== b.tag) return a.tag.localeCompare(b.tag);
      if (a.path !== b.path) return a.path.localeCompare(b.path);
      return HTTP_METHODS.indexOf(a.method) - HTTP_METHODS.indexOf(b.method);
    });
    return out;
  }, [doc]);

  /* ── group by tag ── */
  const grouped = useMemo(() => {
    const byTag: Record<string, NormalizedOperation[]> = {};
    for (const op of operations) {
      (byTag[op.tag] ||= []).push(op);
    }
    return byTag;
  }, [operations]);

  const tagOrder = useMemo(() => {
    // honor doc.tags order first, then any extra tags discovered alphabetically
    const declared = (doc?.tags ?? []).map((t) => t.name);
    const all = new Set(Object.keys(grouped));
    const result: string[] = [];
    for (const t of declared) if (all.has(t)) { result.push(t); all.delete(t); }
    for (const t of Array.from(all).sort()) result.push(t);
    return result;
  }, [doc, grouped]);

  /* ── filter ── */
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return operations.filter((o) => {
      if (activeTag && o.tag !== activeTag) return false;
      if (methodFilter !== 'all' && o.method !== methodFilter) return false;
      if (q) {
        const hay = `${o.path} ${o.op.summary ?? ''} ${o.op.description ?? ''} ${o.tag}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [operations, query, activeTag, methodFilter]);

  const visibleGrouped = useMemo(() => {
    const byTag: Record<string, NormalizedOperation[]> = {};
    for (const op of visible) (byTag[op.tag] ||= []).push(op);
    return tagOrder
      .filter((t) => byTag[t]?.length)
      .map((t) => ({ tag: t, ops: byTag[t] }));
  }, [visible, tagOrder]);

  /* ── tag toggle ── */
  const toggleTag = useCallback((t: string) => {
    setCollapsedTags((prev) => ({ ...prev, [t]: !prev[t] }));
  }, []);

  /* ── scroll to anchor on hash ── */
  useEffect(() => {
    if (!doc) return;
    const h = window.location.hash;
    if (h) {
      const el = document.getElementById(h.slice(1));
      if (el) {
        const timer = setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
        return () => clearTimeout(timer);
      }
    }
  }, [doc]);

  /* ── stats ── */
  const stats = useMemo(() => {
    const total = operations.length;
    const byMethod: Record<string, number> = {};
    for (const o of operations) byMethod[o.method] = (byMethod[o.method] || 0) + 1;
    return { total, tags: tagOrder.length, byMethod };
  }, [operations, tagOrder]);

  /* ──────────── render ──────────── */
  if (loading) {
    return (
      <div className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
        <SkeletonHeader />
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} />)}
        </div>
      </div>
    );
  }

  if (!doc && loadError) {
    return (
      <main className="px-6 sm:px-10 py-12 max-w-4xl mx-auto">
        <LoadError title="OpenAPI 文档加载失败" message={loadError} onRetry={() => void load(true)} />
      </main>
    );
  }

  return (
    <main ref={containerRef} className="mx-auto w-full min-w-0 max-w-7xl px-4 py-6 sm:px-7 sm:py-7 xl:px-9 xl:py-8">
      {loadError && (
        <div className="mb-6">
          <LoadError title="OpenAPI 文档刷新失败" message={loadError} onRetry={() => void load(false)} />
        </div>
      )}
      {/* Header */}
      <div className="mb-8 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            API Reference
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
            {doc?.info?.title ?? 'API Reference'}
            <span className="ml-2 text-xs align-middle inline-flex items-center px-2 py-0.5 rounded-full bg-cream-200 text-ink-500 font-mono">
              v{doc?.info?.version ?? '0.0.0'}
            </span>
          </h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">
            {doc?.info?.description ?? '所有 HTTP 端点参考。Base URL 为 ' + (doc?.servers?.[0]?.url ?? '/api/v1')}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
            <Pill tone="neutral">{stats.total} 个 operation</Pill>
            <Pill tone="neutral">{stats.tags} 个 tag</Pill>
            {(['get','post','put','delete'] as Method[]).filter((m) => stats.byMethod[m]).map((m) => (
              <Pill key={m} tone={m as any}>
                <span className="font-mono uppercase">{m}</span>
                <span className="ml-1 opacity-70">{stats.byMethod[m] ?? 0}</span>
              </Pill>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void load(false)}
            disabled={refreshing}
            className="px-3 py-1.5 text-xs bg-white border border-cream-400 rounded-lg text-ink-600 hover:border-ink-300 hover:text-ink-900 disabled:opacity-50"
          >
            {refreshing ? '刷新中…' : '↻ 刷新'}
          </button>
          <a
            href="/api/docs"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 text-xs bg-ink-900 text-cream-50 rounded-lg hover:bg-ink-800"
          >
            Swagger UI ↗
          </a>
        </div>
      </div>

      {/* Toolbar */}
      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:w-96">
          <input
            type="search"
            aria-label="按路径、摘要或标签搜索 API"
            placeholder="按路径 / summary / tag 搜索..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">⌕</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <MethodChip active={methodFilter === 'all'} onClick={() => setMethodFilter('all')}>全部</MethodChip>
          {(['get','post','put','patch','delete'] as Method[]).map((m) => (
            <MethodChip
              key={m}
              method={m}
              active={methodFilter === m}
              onClick={() => setMethodFilter(methodFilter === m ? 'all' : m)}
            >
              <span className="font-mono uppercase">{m}</span>
            </MethodChip>
          ))}
        </div>
      </div>

      {/* 3-pane layout */}
      <div className="grid grid-cols-12 gap-6">
        {/* Sidebar */}
        <aside className="hidden lg:block lg:col-span-3">
          <div className="sticky top-4 bg-white border border-cream-400 rounded-xl p-3 max-h-[calc(100vh-3rem)] overflow-y-auto">
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium px-2 pb-2">
              Tags
            </div>
            <button
              onClick={() => setActiveTag(null)}
              className={`w-full text-left px-2 py-1.5 rounded-md text-xs ${activeTag === null ? 'bg-claude-50 text-claude-700 font-medium' : 'text-ink-600 hover:bg-cream-100'}`}
            >
              全部 <span className="opacity-50">({operations.length})</span>
            </button>
            <div className="mt-1 space-y-0.5">
              {tagOrder.map((t) => (
                <button
                  key={t}
                  onClick={() => setActiveTag(activeTag === t ? null : t)}
                  className={`w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center justify-between ${activeTag === t ? 'bg-claude-50 text-claude-700 font-medium' : 'text-ink-600 hover:bg-cream-100'}`}
                >
                  <span className="truncate">{t}</span>
                  <span className="opacity-50 ml-1 shrink-0">{grouped[t]?.length ?? 0}</span>
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Main pane */}
        <section className="col-span-12 lg:col-span-9">
          {visibleGrouped.length === 0 ? (
            <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
              <div className="text-4xl mb-3" aria-hidden>⌕</div>
              <div className="font-serif text-lg text-ink-900 mb-1">没找到匹配的端点</div>
              <div className="text-sm text-ink-500">尝试调整搜索词 / tag / method 过滤</div>
            </div>
          ) : (
            visibleGrouped.map((g) => (
              <section key={g.tag} className="mb-8">
                <div
                  id={`tag-${g.tag}`}
                  className="flex items-center justify-between mb-3 pb-2 border-b border-cream-300 cursor-pointer select-none"
                  onClick={() => toggleTag(g.tag)}
                >
                  <h2 className="font-serif text-lg text-ink-900 tracking-tightish flex items-center gap-2">
                    <span className={`inline-block transition-transform ${collapsedTags[g.tag] ? '-rotate-90' : ''}`}>▾</span>
                    {g.tag}
                    <span className="text-[11px] text-ink-400 font-sans font-normal">
                      {g.ops.length} ops
                    </span>
                  </h2>
                  {doc?.tags?.find((t) => t.name === g.tag)?.description && (
                    <span className="text-[11px] text-ink-400 truncate ml-3 max-w-xs">
                      {doc.tags.find((t) => t.name === g.tag)!.description}
                    </span>
                  )}
                </div>
                {!collapsedTags[g.tag] && (
                  <div className="space-y-3">
                    {g.ops.map((op) => (
                      <OperationCard key={op.hash} entry={op} components={doc?.components} />
                    ))}
                  </div>
                )}
              </section>
            ))
          )}
        </section>
      </div>
    </main>
  );
}

/* ────────────────────────────────────────────────────────────────────── */

function OperationCard({
  entry,
  components,
}: {
  entry: NormalizedOperation;
  components?: { schemas?: Record<string, any> };
}) {
  const [open, setOpen] = useState(false);
  const tint = METHOD_TINT[entry.method];

  const { op } = entry;
  const pathParams = (op.parameters ?? []).filter((p) => p.in === 'path');
  const queryParams = (op.parameters ?? []).filter((p) => p.in === 'query');
  const headerParams = (op.parameters ?? []).filter((p) => p.in === 'header');

  const bodyContent = op.requestBody?.content?.['application/json']?.schema;
  const respKeys = Object.keys(op.responses ?? {});
  const okKey = respKeys.find((k) => k.startsWith('2')) ?? respKeys[0];
  const okSchema = okKey ? op.responses?.[okKey]?.content?.['application/json']?.schema : undefined;

  const copy = useCallback(() => {
    const example = generateExampleRequest(entry, components, bodyContent);
    void navigator.clipboard?.writeText(example);
    toast.success('已复制 cURL');
  }, [entry, components, bodyContent]);

  return (
    <article
      id={entry.hash}
      className="bg-white border border-cream-400 rounded-xl overflow-hidden hover:border-ink-200 transition-colors group"
    >
      <header
        className="flex items-center gap-3 px-4 py-3 cursor-pointer select-none"
        onClick={() => setOpen(!open)}
      >
        <span
          className={`shrink-0 px-2 py-0.5 rounded-md font-mono text-[11px] uppercase font-bold border ${tint.bg} ${tint.text} ${tint.border}`}
        >
          {entry.method}
        </span>
        <code className="flex-1 font-mono text-sm text-ink-800 truncate">{entry.path}</code>
        {op.deprecated && (
          <span className="px-2 py-0.5 rounded-full text-[10px] bg-red-50 text-red-700 border border-red-200 font-medium">
            DEPRECATED
          </span>
        )}
        {op.summary && (
          <span className="text-xs text-ink-500 truncate max-w-xs hidden md:inline">
            {op.summary}
          </span>
        )}
        <button
          aria-label="展开/收起"
          className="text-ink-400 hover:text-ink-700 text-sm"
          onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        >
          {open ? '−' : '+'}
        </button>
      </header>

      {open && (
        <div className="px-4 pb-4 border-t border-cream-200 pt-3">
          {op.description && (
            <p className="text-sm text-ink-600 leading-relaxed mb-4 whitespace-pre-wrap">
              {op.description}
            </p>
          )}

          {pathParams.length > 0 && (
            <ParamSection title="Path parameters" params={pathParams} />
          )}
          {queryParams.length > 0 && (
            <ParamSection title="Query parameters" params={queryParams} />
          )}
          {headerParams.length > 0 && (
            <ParamSection title="Header parameters" params={headerParams} />
          )}

          {bodyContent && (
            <section className="mb-4">
              <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium mb-2">
                Request body {op.requestBody?.required && <span className="text-red-500">*</span>}
              </div>
              <SchemaCard schema={bodyContent} components={components} />
            </section>
          )}

          <section className="mb-4">
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium mb-2">
              Responses
            </div>
            <div className="space-y-2">
              {respKeys.map((code) => {
                const r = op.responses?.[code];
                const isOk = code.startsWith('2');
                const isErr = code.startsWith('4') || code.startsWith('5');
                return (
                  <details key={code} className="bg-cream-50/60 border border-cream-300 rounded-lg" open={code === okKey}>
                    <summary className="px-3 py-2 cursor-pointer flex items-center gap-2 text-xs">
                      <span
                        className={`font-mono font-bold px-1.5 py-0.5 rounded ${
                          isOk ? 'bg-emerald-100 text-emerald-700'
                          : isErr ? 'bg-red-100 text-red-700'
                          : 'bg-cream-200 text-ink-600'
                        }`}
                      >
                        {code}
                      </span>
                      <span className="text-ink-700">{r?.description ?? ''}</span>
                    </summary>
                    {r?.content?.['application/json']?.schema && (
                      <div className="px-3 pb-3">
                        <SchemaCard schema={r.content['application/json'].schema} components={components} />
                      </div>
                    )}
                  </details>
                );
              })}
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between mb-2">
              <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
                Example cURL
              </div>
              <button
                onClick={copy}
                className="text-[11px] text-claude-orange hover:underline"
              >
                复制
              </button>
            </div>
            <pre className="bg-ink-900 text-cream-50 text-xs rounded-lg p-3 overflow-x-auto font-mono">
{generateExampleRequest(entry, components, bodyContent)}
            </pre>
          </section>
        </div>
      )}
    </article>
  );
}

/* ───────────── helpers ───────────── */

function ParamSection({
  title,
  params,
}: {
  title: string;
  params: Array<{ name: string; in: string; required?: boolean; description?: string; schema?: any }>;
}) {
  return (
    <section className="mb-4">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium mb-2">
        {title}
      </div>
      <div className="border border-cream-300 rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-cream-100 text-ink-500">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Name</th>
              <th className="text-left px-3 py-2 font-medium">Type</th>
              <th className="text-left px-3 py-2 font-medium">Description</th>
            </tr>
          </thead>
          <tbody>
            {params.map((p) => (
              <tr key={p.name} className="border-t border-cream-200">
                <td className="px-3 py-2 font-mono text-ink-800">
                  {p.name}
                  {p.required && <span className="ml-1 text-red-500">*</span>}
                </td>
                <td className="px-3 py-2 font-mono text-ink-500">{schemaTypeOf(p.schema)}</td>
                <td className="px-3 py-2 text-ink-600">{p.description ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SchemaCard({
  schema,
  components,
}: {
  schema: any;
  components?: { schemas?: Record<string, any> };
}) {
  const resolved = resolveSchema(schema, components);
  if (!resolved) {
    return <div className="text-xs text-ink-400 italic px-3 py-2">(无 schema)</div>;
  }
  // primitive
  if (resolved.type && !resolved.properties && resolved.type !== 'object' && resolved.type !== 'array') {
    return (
      <div className="border border-cream-300 rounded-lg p-3 text-xs text-ink-600 font-mono">
        {schemaTypeOf(resolved)}
      </div>
    );
  }
  return (
    <div className="border border-cream-300 rounded-lg overflow-hidden">
      <pre className="bg-cream-50/60 text-xs p-3 overflow-x-auto font-mono text-ink-700 leading-relaxed max-h-96">
{JSON.stringify(generateExampleValue(resolved, components, 0), null, 2)}
      </pre>
      {resolved.properties && (
        <div className="border-t border-cream-300">
          <table className="w-full text-xs">
            <thead className="bg-cream-100 text-ink-500">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Field</th>
                <th className="text-left px-3 py-2 font-medium">Type</th>
                <th className="text-left px-3 py-2 font-medium">Description</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(resolved.properties as Record<string, any>).map(([k, v]) => {
                const required = Array.isArray(resolved.required) && resolved.required.includes(k);
                return (
                  <tr key={k} className="border-t border-cream-200">
                    <td className="px-3 py-2 font-mono text-ink-800">
                      {k}
                      {required && <span className="ml-1 text-red-500">*</span>}
                    </td>
                    <td className="px-3 py-2 font-mono text-ink-500">{schemaTypeOf(v)}</td>
                    <td className="px-3 py-2 text-ink-600">{(v as any)?.description ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function resolveSchema(schema: any, components?: { schemas?: Record<string, any> }): any {
  if (!schema) return null;
  if (schema.$ref && typeof schema.$ref === 'string') {
    // expects "#/components/schemas/Foo"
    const name = schema.$ref.replace('#/components/schemas/', '');
    return components?.schemas?.[name] ?? null;
  }
  if (schema.allOf && Array.isArray(schema.allOf)) {
    // shallow merge
    const merged: any = { type: 'object', properties: {}, required: [] };
    for (const part of schema.allOf) {
      const r = resolveSchema(part, components);
      if (r?.properties) Object.assign(merged.properties, r.properties);
      if (Array.isArray(r?.required)) merged.required.push(...r.required);
    }
    return merged;
  }
  return schema;
}

function schemaTypeOf(s: any): string {
  if (!s) return 'any';
  if (s.$ref) return s.$ref.replace('#/components/schemas/', '');
  if (s.type === 'array') {
    return `${schemaTypeOf(s.items)}[]`;
  }
  if (s.enum && Array.isArray(s.enum)) {
    return s.enum.map((e: any) => JSON.stringify(e)).join(' | ');
  }
  if (s.type) return s.type + (s.format ? `<${s.format}>` : '');
  if (s.oneOf || s.anyOf) return 'union';
  return 'any';
}

function generateExampleValue(schema: any, components?: { schemas?: Record<string, any> }, depth = 0): any {
  if (depth > 4) return '…';
  const s = resolveSchema(schema, components);
  if (!s) return null;
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (s.enum && Array.isArray(s.enum)) return s.enum[0];
  if (s.type === 'string') {
    if (s.format === 'date-time') return new Date().toISOString();
    if (s.format === 'email') return 'user@example.com';
    if (s.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
    return 'string';
  }
  if (s.type === 'integer' || s.type === 'number') return 0;
  if (s.type === 'boolean') return false;
  if (s.type === 'array') return [generateExampleValue(s.items, components, depth + 1)];
  if (s.type === 'object' || s.properties) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, any>)) {
      out[k] = generateExampleValue(v, components, depth + 1);
    }
    return out;
  }
  return null;
}

function generateExampleRequest(
  entry: NormalizedOperation,
  components: { schemas?: Record<string, any> } | undefined,
  bodySchema: any,
): string {
  const base = '/api/v1';
  let pathStr = entry.path;
  const pathParams = (entry.op.parameters ?? []).filter((p) => p.in === 'path');
  for (const p of pathParams) {
    pathStr = pathStr.replace(`{${p.name}}`, `<${p.name}>`);
  }
  const lines: string[] = [];
  lines.push(`curl -X ${entry.method.toUpperCase()} \\`);
  lines.push(`  '${base}${pathStr}' \\`);
  lines.push(`  -H 'Authorization: Bearer <token>' \\`);
  if (bodySchema) {
    lines.push(`  -H 'Content-Type: application/json' \\`);
    const example = generateExampleValue(bodySchema, components, 0);
    lines.push(`  -d '${JSON.stringify(example)}'`);
  } else {
    // strip trailing backslash from last line
    lines[lines.length - 1] = lines[lines.length - 1].replace(/ \\$/, '');
  }
  return lines.join('\n');
}

/* ────── primitives ────── */

function Pill({ tone, children }: { tone: 'neutral' | 'get' | 'post' | 'put' | 'delete' | string; children: React.ReactNode }) {
  const tint = METHOD_TINT[tone as Method];
  if (tint) {
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full border ${tint.bg} ${tint.text} ${tint.border}`}>
        {children}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-white text-ink-600 border border-cream-400">
      {children}
    </span>
  );
}

function MethodChip({
  active,
  method,
  onClick,
  children,
}: {
  active: boolean;
  method?: Method;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const tint = method ? METHOD_TINT[method] : null;
  return (
    <button
      onClick={onClick}
      className={[
        'px-2.5 py-1 text-[11px] rounded-full border font-medium transition-colors',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : tint
            ? `${tint.bg} ${tint.text} ${tint.border} hover:opacity-80`
            : 'bg-white text-ink-600 border-cream-400 hover:border-ink-300',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

function SkeletonHeader() {
  return (
    <div className="mb-8">
      <div className="h-3 w-24 bg-cream-300 rounded mb-3 animate-pulse" />
      <div className="h-8 w-64 bg-cream-300 rounded animate-pulse" />
      <div className="h-3 w-96 bg-cream-300 rounded mt-3 animate-pulse" />
    </div>
  );
}

function SkeletonRow() {
  return (
    <div className="h-14 bg-white border border-cream-400 rounded-xl animate-pulse" />
  );
}
