'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  Eyebrow,
  Field,
  Input,
  LoadingRow,
  PageHeader,
  SectionTitle,
} from '@/components/ui/primitives';

/**
 * /tool-catalog/custom — 租户自定义 MCP 工具管理
 *
 * 设计:
 *  - 同 /tool-catalog 风格: PageHeader + 卡片网格 + 抽屉 Dialog
 *  - 左侧列表 (CustomToolCard) → 点击展开侧栏详情 + 调用历史
 *  - 顶部「+ 新建工具」按钮 → 弹出 CreateForm（endpoint / method / inputSchema JSON）
 *  - 「测试调用」按钮：把当前 schema 当 form 实例化（朴素 textarea JSON 写入），
 *    打 POST /custom-mcp/:id/invoke，结果 pretty-print 在右侧
 *  - 所有 token 走 cream-* / ink-* / claude-orange；toast 友好报错
 *
 * 故意不引入 SchemaForm: 自定义 JSON Schema 表单渲染器在 /tool-catalog 已经存在,
 * 在这里我们让用户直接写 JSON 输入 —— 因为自定义工具的 schema 由租户掌握,
 * 调试时贴 JSON 比每个字段拖一遍快。
 */

interface CustomTool {
  id: string;
  name: string;
  description: string;
  endpoint: string;
  method: 'GET' | 'POST';
  hasAuthHeader: boolean;
  inputSchema: any;
  outputSchema: any;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface CallRecord {
  id: string;
  statusCode: number | null;
  durationMs: number;
  errorMessage: string | null;
  calledAt: string;
  input: any;
  output: any;
}

export default function CustomMcpPage() {
  return (
    <Suspense fallback={null}>
      <CustomMcpInner />
    </Suspense>
  );
}

function CustomMcpInner() {
  const t = useTranslations('customMcp');

  const [tools, setTools] = useState<CustomTool[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [openTool, setOpenTool] = useState<CustomTool | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const token = getToken();
      const res = await fetch('/api/v1/custom-mcp', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as CustomTool[];
      setTools(j);
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(e?.message ?? 'load failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const filtered = useMemo(() => {
    if (!tools) return [];
    const q = search.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter((tool) =>
      `${tool.name} ${tool.description} ${tool.endpoint}`.toLowerCase().includes(q),
    );
  }, [tools, search]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      <PageHeader
        eyebrow={t('eyebrow')}
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button onClick={() => setShowCreate(true)} size="md">
            + {t('createCta')}
          </Button>
        }
      />

      {/* search */}
      <div className="mb-8 flex items-center gap-3">
        <div className="relative w-full sm:w-80">
          <input
            type="search"
            aria-label={t('searchPlaceholder')}
            placeholder={t('searchPlaceholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">⌕</span>
        </div>
        <span className="text-xs text-ink-400">
          {tools ? t('total', { count: tools.length }) : ''}
        </span>
      </div>

      {/* list */}
      {loading && !tools ? (
        <LoadingRow label={t('loading')} />
      ) : error ? (
        <EmptyState icon="!" title={t('loadFailed')} hint={error} action={
          <Button variant="secondary" size="sm" onClick={() => load()}>{t('retry')}</Button>
        } />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="+"
          title={tools && tools.length === 0 ? t('emptyTitle') : t('noMatch')}
          hint={tools && tools.length === 0 ? t('emptyHint') : t('noMatchHint')}
          action={
            tools && tools.length === 0 ? (
              <Button onClick={() => setShowCreate(true)} size="sm">
                + {t('createCta')}
              </Button>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => setSearch('')}>
                {t('clearSearch')}
              </Button>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filtered.map((tool) => (
            <CustomToolCard
              key={tool.id}
              tool={tool}
              onOpen={() => setOpenTool(tool)}
            />
          ))}
        </div>
      )}

      {/* footer hint card */}
      <div className="mt-12 bg-cream-200/60 border border-cream-400 rounded-xl p-5">
        <p className="text-sm font-medium text-ink-800 mb-1">{t('footerTitle')}</p>
        <p className="text-xs text-ink-500 leading-relaxed">
          {t('footerHint')}
        </p>
      </div>

      {showCreate && (
        <CreateDialog
          onClose={() => setShowCreate(false)}
          onCreated={(tool) => {
            setShowCreate(false);
            setTools((prev) => (prev ? [tool, ...prev] : [tool]));
            toast.success(t('createdToast'));
          }}
        />
      )}

      {openTool && (
        <DetailDialog
          tool={openTool}
          onClose={() => setOpenTool(null)}
          onUpdated={(updated) => {
            setTools((prev) => prev?.map((x) => (x.id === updated.id ? updated : x)) ?? null);
            setOpenTool(updated);
          }}
          onDeleted={(id) => {
            setTools((prev) => prev?.filter((x) => x.id !== id) ?? null);
            setOpenTool(null);
            toast.success(t('deletedToast'));
          }}
        />
      )}
    </main>
  );
}

/* ───────────────────── Card ───────────────────── */

function CustomToolCard({ tool, onOpen }: { tool: CustomTool; onOpen: () => void }) {
  return (
    <button
      onClick={onOpen}
      className="group text-left bg-white border border-cream-400 rounded-2xl p-5 flex flex-col min-h-[200px] relative transition-all duration-200 hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 focus:outline-none focus-visible:shadow-ringClaude"
    >
      <div className="flex items-start justify-between mb-4">
        <div
          className="w-11 h-11 rounded-lg flex items-center justify-center font-serif text-base text-white shadow-soft"
          style={{ backgroundColor: tool.enabled ? '#0F8F6F' : '#9CA3AF' }}
          aria-hidden
        >
          {tool.name.slice(0, 2).toUpperCase()}
        </div>
        <div className="flex flex-col items-end gap-1">
          <Chip tone={tool.enabled ? 'success' : 'neutral'}>
            {tool.enabled ? 'enabled' : 'disabled'}
          </Chip>
          <Chip tone="neutral">{tool.method}</Chip>
        </div>
      </div>

      <div className="mb-4 flex-1">
        <h3 className="font-serif text-base text-ink-900 mb-1 tracking-tightish break-all">
          {tool.name}
        </h3>
        <p className="text-xs text-ink-500 leading-relaxed line-clamp-2">
          {tool.description || '(no description)'}
        </p>
      </div>

      <div className="pt-3 border-t border-cream-200">
        <code className="text-[10px] text-ink-400 font-mono truncate block" title={tool.endpoint}>
          {redactEndpointForDisplay(tool.endpoint)}
        </code>
        {tool.hasAuthHeader && (
          <div className="mt-1.5">
            <Chip tone="orange">auth</Chip>
          </div>
        )}
      </div>

      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </button>
  );
}

/* ───────────────────── Create Dialog ───────────────────── */

function CreateDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (tool: CustomTool) => void;
}) {
  const t = useTranslations('customMcp');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [endpoint, setEndpoint] = useState('https://');
  const [method, setMethod] = useState<'GET' | 'POST'>('POST');
  const [authHeader, setAuthHeader] = useState('');
  const [schemaText, setSchemaText] = useState(
    JSON.stringify(
      {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'search text' },
        },
        required: ['query'],
      },
      null,
      2,
    ),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    let inputSchema: any;
    try {
      inputSchema = JSON.parse(schemaText);
    } catch (e) {
      setError(t('invalidSchemaJson'));
      setSubmitting(false);
      return;
    }
    try {
      const token = getToken();
      const res = await fetch('/api/v1/custom-mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          name,
          description,
          endpoint,
          method,
          authHeader: authHeader || undefined,
          inputSchema,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.detail || body?.message || `HTTP ${res.status}`);
        return;
      }
      onCreated(body as CustomTool);
    } catch (e: any) {
      setError(e?.message ?? 'request failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-stretch justify-end bg-ink-900/40"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-full bg-white border-l border-cream-400 shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-cream-300 sticky top-0 bg-white/95 backdrop-blur z-10 flex items-start justify-between gap-3">
          <div>
            <Eyebrow>{t('eyebrow')}</Eyebrow>
            <h2 className="font-serif text-xl text-ink-900 mt-1">{t('createTitle')}</h2>
            <p className="text-xs text-ink-500 mt-1 leading-relaxed">{t('createSubtitle')}</p>
          </div>
          <button
            onClick={onClose}
            aria-label={t('close')}
            className="shrink-0 w-8 h-8 rounded-full text-ink-500 hover:bg-cream-200 flex items-center justify-center text-lg"
          >
            ×
          </button>
        </div>

        <div className="px-6 py-5 space-y-5">
          <Field label={t('field.name')} hint={t('field.nameHint')}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="search_my_inventory"
              autoFocus
            />
          </Field>
          <Field label={t('field.description')} hint={t('field.descriptionHint')}>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('field.descriptionPlaceholder')}
            />
          </Field>
          <Field label={t('field.endpoint')} hint={t('field.endpointHint')}>
            <Input
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://api.your-domain.com/v1/search"
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field label={t('field.method')}>
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value as 'GET' | 'POST')}
                className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
              </select>
            </Field>
            <Field label={t('field.authHeader')} hint={t('field.authHeaderHint')}>
              <Input
                value={authHeader}
                onChange={(e) => setAuthHeader(e.target.value)}
                placeholder="Bearer sk-..."
              />
            </Field>
          </div>

          <Field label={t('field.inputSchema')} hint={t('field.inputSchemaHint')}>
            <textarea
              value={schemaText}
              onChange={(e) => setSchemaText(e.target.value)}
              rows={12}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs font-mono text-ink-800 focus:outline-none focus:bg-white focus:border-claude-400 focus:shadow-ringClaude"
            />
          </Field>

          {error && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700 whitespace-pre-wrap">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button onClick={submit} loading={submitting} disabled={!name || !description || !endpoint}>
              {t('create')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────── Detail Dialog ───────────────────── */

function DetailDialog({
  tool,
  onClose,
  onUpdated,
  onDeleted,
}: {
  tool: CustomTool;
  onClose: () => void;
  onUpdated: (tool: CustomTool) => void;
  onDeleted: (id: string) => void;
}) {
  const t = useTranslations('customMcp');
  const [tab, setTab] = useState<'invoke' | 'history' | 'edit'>('invoke');

  useEffect(() => {
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const toggleEnabled = async () => {
    try {
      const token = getToken();
      const res = await fetch(`/api/v1/custom-mcp/${tool.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ enabled: !tool.enabled }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const updated = (await res.json()) as CustomTool;
      onUpdated(updated);
      toast.success(updated.enabled ? t('enabledToast') : t('disabledToast'));
    } catch (e: any) {
      toast.error(e?.message ?? 'update failed');
    }
  };

  const deleteTool = async () => {
    if (!confirm(t('deleteConfirm', { name: tool.name }))) return;
    try {
      const token = getToken();
      const res = await fetch(`/api/v1/custom-mcp/${tool.id}`, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onDeleted(tool.id);
    } catch (e: any) {
      toast.error(e?.message ?? 'delete failed');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-stretch justify-end bg-ink-900/40"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl h-full bg-white border-l border-cream-400 shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-cream-300 sticky top-0 bg-white/95 backdrop-blur z-10">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div className="min-w-0">
              <Eyebrow>{tool.method} · {tool.enabled ? 'enabled' : 'disabled'}</Eyebrow>
              <h2 className="font-serif text-xl text-ink-900 mt-1 break-all">{tool.name}</h2>
              <p className="text-xs text-ink-500 mt-1 leading-relaxed">{tool.description}</p>
              <code className="text-[10px] text-ink-400 font-mono mt-2 block break-all" title={tool.endpoint}>
                {tool.endpoint}
              </code>
            </div>
            <button
              onClick={onClose}
              aria-label={t('close')}
              className="shrink-0 w-8 h-8 rounded-full text-ink-500 hover:bg-cream-200 flex items-center justify-center text-lg"
            >
              ×
            </button>
          </div>

          <div className="flex items-center gap-2">
            <TabButton active={tab === 'invoke'} onClick={() => setTab('invoke')}>{t('tab.invoke')}</TabButton>
            <TabButton active={tab === 'history'} onClick={() => setTab('history')}>{t('tab.history')}</TabButton>
            <TabButton active={tab === 'edit'} onClick={() => setTab('edit')}>{t('tab.edit')}</TabButton>
            <div className="ml-auto flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={toggleEnabled}>
                {tool.enabled ? t('disableCta') : t('enableCta')}
              </Button>
              <Button variant="danger" size="sm" onClick={deleteTool}>
                {t('delete')}
              </Button>
            </div>
          </div>
        </div>

        <div className="px-6 py-5">
          {tab === 'invoke' && <InvokeTab tool={tool} />}
          {tab === 'history' && <HistoryTab toolId={tool.id} />}
          {tab === 'edit' && <EditTab tool={tool} onUpdated={onUpdated} />}
        </div>
      </div>
    </div>
  );
}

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
        'px-3 py-1.5 text-xs rounded-full border font-medium transition-colors',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

/* ───────────────────── Invoke Tab ───────────────────── */

function InvokeTab({ tool }: { tool: CustomTool }) {
  const t = useTranslations('customMcp');
  const [inputText, setInputText] = useState(() => buildSampleInput(tool.inputSchema));
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setRunning(true);
    setError(null);
    setResult(null);
    let input: any;
    try {
      input = inputText.trim() ? JSON.parse(inputText) : {};
    } catch {
      setError(t('invalidInputJson'));
      setRunning(false);
      return;
    }
    try {
      const token = getToken();
      const res = await fetch(`/api/v1/custom-mcp/${tool.id}/invoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ input }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.detail || body?.message || `HTTP ${res.status}`);
        return;
      }
      setResult(body);
    } catch (e: any) {
      setError(e?.message ?? 'request failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionTitle title={t('invokeInputTitle')} />
      <textarea
        value={inputText}
        onChange={(e) => setInputText(e.target.value)}
        rows={10}
        className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs font-mono text-ink-800 focus:outline-none focus:bg-white focus:border-claude-400 focus:shadow-ringClaude"
      />

      <div className="flex items-center gap-2">
        <Button onClick={run} loading={running}>
          {t('runCta')}
        </Button>
        <span className="text-[11px] text-ink-400">{t('timeoutHint')}</span>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-700 whitespace-pre-wrap">
          {error}
        </div>
      )}

      {result && (
        <div>
          <SectionTitle title={t('resultTitle')} />
          <div className="flex items-center gap-3 text-[11px] text-ink-500 mb-2">
            <span>
              status:{' '}
              <span className={statusColor(result.statusCode)}>
                {result.statusCode ?? 'n/a'}
              </span>
            </span>
            <span>·</span>
            <span className="tabular-nums">{result.durationMs}ms</span>
            {result.error && (
              <>
                <span>·</span>
                <span className="text-red-600">{result.error}</span>
              </>
            )}
          </div>
          <pre className="bg-ink-900 text-cream-50 rounded-lg p-4 text-[11px] font-mono overflow-auto max-h-96 leading-relaxed">
            {JSON.stringify(result.output, null, 2)}
          </pre>
        </div>
      )}

      <Card className="p-4">
        <div className="text-xs text-ink-500 mb-2">{t('schemaTitle')}</div>
        <pre className="text-[11px] font-mono text-ink-700 overflow-auto max-h-48">
          {JSON.stringify(tool.inputSchema, null, 2)}
        </pre>
      </Card>
    </div>
  );
}

/* ───────────────────── History Tab ───────────────────── */

function HistoryTab({ toolId }: { toolId: string }) {
  const t = useTranslations('customMcp');
  const [calls, setCalls] = useState<CallRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = getToken();
      const res = await fetch(`/api/v1/custom-mcp/${toolId}/calls?limit=50`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as CallRecord[];
      setCalls(j);
    } catch (e: any) {
      setError(e?.message ?? 'load failed');
    } finally {
      setLoading(false);
    }
  }, [toolId]);

  useEffect(() => { load(); }, [load]);

  if (loading && !calls) return <LoadingRow label={t('loadingHistory')} />;
  if (error) return <EmptyState icon="!" title={t('loadFailed')} hint={error} />;
  if (!calls || calls.length === 0) return <EmptyState icon="-" title={t('emptyHistory')} hint={t('emptyHistoryHint')} />;

  return (
    <div className="space-y-3">
      {calls.map((c) => (
        <Card key={c.id} className="p-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <div className="flex items-center gap-2 text-[11px]">
              <span className={statusColor(c.statusCode)}>{c.statusCode ?? 'n/a'}</span>
              <span className="text-ink-400">·</span>
              <span className="tabular-nums text-ink-600">{c.durationMs}ms</span>
              <span className="text-ink-400">·</span>
              <span className="text-ink-500">{new Date(c.calledAt).toLocaleString()}</span>
            </div>
            {c.errorMessage && <Chip tone="warn">err</Chip>}
          </div>
          {c.errorMessage && (
            <div className="text-[11px] text-red-600 mb-2 break-all">{c.errorMessage}</div>
          )}
          <details>
            <summary className="cursor-pointer text-[11px] text-ink-500 hover:text-ink-700">
              {t('viewDetails')}
            </summary>
            <div className="mt-2 grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-ink-400 mb-1">in</div>
                <pre className="bg-cream-100 rounded-lg p-2 text-[10px] font-mono text-ink-800 overflow-auto max-h-40">
                  {JSON.stringify(c.input, null, 2)}
                </pre>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-ink-400 mb-1">out</div>
                <pre className="bg-cream-100 rounded-lg p-2 text-[10px] font-mono text-ink-800 overflow-auto max-h-40">
                  {JSON.stringify(c.output, null, 2)}
                </pre>
              </div>
            </div>
          </details>
        </Card>
      ))}
    </div>
  );
}

/* ───────────────────── Edit Tab ───────────────────── */

function EditTab({
  tool,
  onUpdated,
}: {
  tool: CustomTool;
  onUpdated: (tool: CustomTool) => void;
}) {
  const t = useTranslations('customMcp');
  const [description, setDescription] = useState(tool.description);
  const [endpoint, setEndpoint] = useState(tool.endpoint);
  const [method, setMethod] = useState<'GET' | 'POST'>(tool.method);
  const [authHeader, setAuthHeader] = useState('');
  const [schemaText, setSchemaText] = useState(JSON.stringify(tool.inputSchema, null, 2));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    let inputSchema: any;
    try {
      inputSchema = JSON.parse(schemaText);
    } catch {
      setError(t('invalidSchemaJson'));
      setSubmitting(false);
      return;
    }
    try {
      const token = getToken();
      const body: any = { description, endpoint, method, inputSchema };
      // Only send authHeader if user typed something — empty string means "clear".
      if (authHeader !== '') body.authHeader = authHeader;
      const res = await fetch(`/api/v1/custom-mcp/${tool.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const resp = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(resp?.detail || resp?.message || `HTTP ${res.status}`);
        return;
      }
      toast.success(t('updatedToast'));
      onUpdated(resp as CustomTool);
    } catch (e: any) {
      setError(e?.message ?? 'update failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <Field label={t('field.description')}>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label={t('field.endpoint')}>
        <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('field.method')}>
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as 'GET' | 'POST')}
            className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          >
            <option value="POST">POST</option>
            <option value="GET">GET</option>
          </select>
        </Field>
        <Field label={t('field.authHeader')} hint={tool.hasAuthHeader ? t('field.authHeaderReplaceHint') : t('field.authHeaderHint')}>
          <Input
            value={authHeader}
            onChange={(e) => setAuthHeader(e.target.value)}
            placeholder={tool.hasAuthHeader ? '(stored — leave blank to keep)' : 'Bearer sk-...'}
          />
        </Field>
      </div>
      <Field label={t('field.inputSchema')}>
        <textarea
          value={schemaText}
          onChange={(e) => setSchemaText(e.target.value)}
          rows={12}
          className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs font-mono text-ink-800 focus:outline-none focus:bg-white focus:border-claude-400 focus:shadow-ringClaude"
        />
      </Field>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700 whitespace-pre-wrap">
          {error}
        </div>
      )}

      <div className="flex justify-end">
        <Button onClick={submit} loading={submitting}>
          {t('saveCta')}
        </Button>
      </div>
    </div>
  );
}

/* ───────────────────── helpers ───────────────────── */

function buildSampleInput(schema: any): string {
  if (!schema || typeof schema !== 'object') return '{}';
  const sample: Record<string, any> = {};
  const props = schema.properties || {};
  for (const [k, v] of Object.entries<any>(props)) {
    if (v?.type === 'string') sample[k] = v.example ?? '';
    else if (v?.type === 'number' || v?.type === 'integer') sample[k] = 0;
    else if (v?.type === 'boolean') sample[k] = false;
    else if (v?.type === 'array') sample[k] = [];
    else if (v?.type === 'object') sample[k] = {};
    else sample[k] = null;
  }
  return JSON.stringify(sample, null, 2);
}

function statusColor(code: number | null | undefined): string {
  if (code == null) return 'text-ink-400';
  if (code >= 200 && code < 300) return 'text-emerald-700';
  if (code >= 400 && code < 500) return 'text-amber-700';
  if (code >= 500) return 'text-red-700';
  return 'text-ink-600';
}

function redactEndpointForDisplay(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return url;
  }
}
