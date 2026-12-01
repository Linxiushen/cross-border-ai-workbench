'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Upload, X } from 'lucide-react';
import {
  ragApi,
  ingestionApi,
  fmtDateTime,
  MAX_INGESTION_PDF_BYTES,
  type IngestionJob,
  type KnowledgeDoc,
  type RagSearchResult,
} from '@/lib/api-ext';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { LoadError } from '@/components/ui/load-error';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { createPollLoop } from '@/lib/poll-loop';

type Tab = 'docs' | 'ingest' | 'search';

export default function KnowledgePage() {
  const [tab, setTab] = useState<Tab>('docs');
  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-5xl mx-auto">
      <h1 className="text-2xl font-semibold mb-1">知识库 (RAG)</h1>
      <p className="text-sm text-ink-600 mb-6">上传产品手册 / 政策 / 竞品资料，让 AI 助手检索引用</p>
      <div className="border-b border-ink-200 mb-5 flex gap-1 overflow-x-auto">
        {(['docs', 'ingest', 'search'] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`px-4 py-2.5 text-sm font-medium border-b-2 min-h-[44px] shrink-0 ${tab === t ? 'border-claude-orange text-claude-orange' : 'border-transparent text-ink-600 hover:text-ink-900'}`}>
            {t === 'docs' ? '文档' : t === 'ingest' ? '导入' : '检索测试'}
          </button>
        ))}
      </div>
      {tab === 'docs' && <DocsTab />}
      {tab === 'ingest' && <IngestTab />}
      {tab === 'search' && <SearchTab />}
    </div>
  );
}

function DocsTab() {
  const [docs, setDocs] = useState<KnowledgeDoc[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const loadRequests = useRef(createLatestRequestGuard());
  const deleteLock = useRef(false);
  const deleteController = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const guard = loadRequests.current;
    const ticket = guard.begin();
    try {
      const nextDocs = await ragApi.listDocs(ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      setDocs(nextDocs);
      setLoadError(null);
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) setLoadError(errorText(error, '文档列表读取失败'));
    } finally {
      guard.finish(ticket);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      loadRequests.current.cancel();
      deleteController.current?.abort();
      deleteController.current = null;
    };
  }, [load]);

  const del = async (id: string) => {
    if (deleteLock.current) return;
    deleteLock.current = true;
    try {
      if (!(await confirmDialog({ title: '删除此文档?', body: '文档及其所有 chunks 将被永久删除,不可恢复。', confirmText: '删除', danger: true }))) return;
      if (!mounted.current) return;
      const controller = new AbortController();
      deleteController.current = controller;
      setDeletingId(id);
      try {
        await ragApi.deleteDoc(id, controller.signal);
        if (mounted.current) await load();
      } catch (error) {
        if (mounted.current && !isAbortError(error)) setLoadError(errorText(error, '文档删除失败'));
      } finally {
        if (deleteController.current === controller) deleteController.current = null;
        if (mounted.current) setDeletingId(null);
      }
    } finally {
      deleteLock.current = false;
    }
  };

  if (docs === null) {
    return loadError
      ? <LoadError title="知识库读取失败" message={loadError} onRetry={() => void load()} />
      : <Empty hint="正在读取知识库…" />;
  }

  return (
    <div className="space-y-4">
      {loadError && <LoadError title="知识库刷新失败" message={loadError} onRetry={() => void load()} />}
      {docs.length === 0 ? <Empty hint="知识库为空，去「导入」添加" /> : (
        <table className="w-full text-sm">
          <thead className="text-left text-ink-600 text-xs uppercase"><tr><th className="py-2 px-3">标题</th><th className="py-2 px-3">来源</th><th className="py-2 px-3 text-right">分块</th><th className="py-2 px-3">状态</th><th className="py-2 px-3">创建</th><th className="py-2 px-3"></th></tr></thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id} className="border-t border-ink-100">
                <td className="py-2 px-3">{d.title}</td>
                <td className="py-2 px-3 text-xs text-ink-500">{d.source}</td>
                <td className="py-2 px-3 text-right">{d.chunkCount}</td>
                <td className="py-2 px-3"><span className="text-xs px-1.5 py-0.5 rounded bg-cream-100">{d.status}</span></td>
                <td className="py-2 px-3 text-xs text-ink-500">{fmtDateTime(d.createdAt)}</td>
                <td className="py-2 px-3 text-right"><button onClick={() => void del(d.id)} disabled={deletingId !== null} className="text-xs text-red-600 hover:underline disabled:opacity-50">{deletingId === d.id ? '删除中…' : '删除'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function IngestTab() {
  const [mode, setMode] = useState<'text' | 'url' | 'pdf'>('text');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [jobs, setJobs] = useState<IngestionJob[] | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitPhase, setSubmitPhase] = useState<'uploading' | 'ingesting' | null>(null);
  const jobsRequests = useRef(createLatestRequestGuard());
  const submitLock = useRef(false);
  const submitController = useRef<AbortController | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);

  const loadJobs = useCallback(async () => {
    const guard = jobsRequests.current;
    const ticket = guard.begin();
    try {
      const nextJobs = await ingestionApi.listJobs(20, ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      setJobs(nextJobs);
      setJobsError(null);
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) setJobsError(errorText(error, '导入任务读取失败'));
    } finally {
      guard.finish(ticket);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    const loop = createPollLoop(loadJobs, 3_000);
    void loadJobs().finally(() => {
      if (!disposed) loop.start();
    });
    return () => {
      disposed = true;
      mounted.current = false;
      loop.stop();
      jobsRequests.current.cancel();
      submitController.current?.abort();
      submitController.current = null;
    };
  }, [loadJobs]);

  const selectPdf = (file: File | null) => {
    if (!file) return;
    const mimeType = file.type.toLowerCase().split(';')[0].trim();
    if (!file.name.toLowerCase().endsWith('.pdf') || (mimeType && mimeType !== 'application/pdf')) {
      setPdfFile(null);
      setMsg('失败: 请选择 PDF 文件');
      return;
    }
    if (file.size < 1 || file.size > MAX_INGESTION_PDF_BYTES) {
      setPdfFile(null);
      setMsg('失败: PDF 文件必须小于或等于 25 MiB');
      return;
    }
    setPdfFile(file);
    setMsg(null);
    if (!title.trim()) setTitle(file.name.replace(/\.pdf$/i, ''));
  };

  const clearPdf = () => {
    setPdfFile(null);
    if (pdfInputRef.current) pdfInputRef.current.value = '';
  };

  const submit = async () => {
    if (submitLock.current) return;
    const trimmedContent = content.trim();
    if ((mode === 'pdf' && !pdfFile) || (mode !== 'pdf' && !trimmedContent)) return;
    const tagArr = tags.split(',').map((s) => s.trim()).filter(Boolean);
    if (tagArr.length > 32 || tagArr.some((tag) => tag.length > 64)) {
      setMsg('失败: 最多 32 个标签，每个标签不超过 64 个字符');
      return;
    }

    submitLock.current = true;
    const controller = new AbortController();
    submitController.current = controller;
    setSubmitting(true);
    setMsg(null);
    try {
      if (mode === 'text') {
        setSubmitPhase('ingesting');
        const result = await ragApi.ingestText(title.trim() || 'Untitled', content, tagArr, controller.signal);
        if (mounted.current) setMsg(`已导入 ${result.chunkCount} chunks`);
      } else if (mode === 'url') {
        setSubmitPhase('ingesting');
        await ingestionApi.ingestUrl(trimmedContent, title.trim() || undefined, tagArr, controller.signal);
        if (mounted.current) setMsg('URL 任务已提交，后台处理中');
      } else {
        setSubmitPhase('uploading');
        const asset = await ingestionApi.uploadPdfAsset(pdfFile!, controller.signal);
        if (mounted.current) setSubmitPhase('ingesting');
        await ingestionApi.ingestPdf(asset.assetUrl, title.trim() || pdfFile!.name.replace(/\.pdf$/i, ''), tagArr, controller.signal);
        if (mounted.current) setMsg('PDF 任务已提交，后台处理中');
      }
      if (mounted.current) {
        setContent('');
        if (mode === 'pdf') clearPdf();
      }
      if (mounted.current) await loadJobs();
    } catch (error) {
      if (mounted.current && !isAbortError(error)) setMsg(`失败: ${errorText(error, '导入请求失败')}`);
    } finally {
      submitLock.current = false;
      if (submitController.current === controller) submitController.current = null;
      if (mounted.current) {
        setSubmitting(false);
        setSubmitPhase(null);
      }
    }
  };

  const canSubmit = mode === 'pdf' ? pdfFile !== null : content.trim().length > 0;
  const submitLabel = submitPhase === 'uploading' ? '上传中…' : submitPhase === 'ingesting' ? '导入中…' : '导入';

  return (
    <div className="space-y-5">
      <div className="inline-flex border border-ink-200 rounded-lg overflow-hidden text-sm">
        {(['text', 'url', 'pdf'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} disabled={submitting} className={`px-4 py-1.5 disabled:opacity-50 ${mode === m ? 'bg-claude-orange text-white' : 'bg-white'}`}>{m === 'text' ? '粘贴文本' : m === 'url' ? '网页 URL' : 'PDF'}</button>
        ))}
      </div>
      <fieldset disabled={submitting} className="space-y-3">
        <input placeholder="标题" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm disabled:bg-cream-100" />
        {mode === 'text' && (
          <textarea placeholder="粘贴文本内容…" value={content} onChange={(e) => setContent(e.target.value)} rows={8} className="w-full border border-ink-200 rounded px-3 py-2 text-sm disabled:bg-cream-100" />
        )}
        {mode === 'url' && (
          <input type="url" placeholder="https://..." value={content} onChange={(e) => setContent(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm disabled:bg-cream-100" />
        )}
        {mode === 'pdf' && (
          <div className="rounded-lg border border-dashed border-ink-200 bg-cream-50 p-4">
            <input ref={pdfInputRef} type="file" accept=".pdf,application/pdf" className="hidden" onChange={(event) => selectPdf(event.currentTarget.files?.[0] ?? null)} />
            {pdfFile ? (
              <div className="flex min-w-0 items-center gap-3">
                <FileText size={18} className="shrink-0 text-claude-orange" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-ink-800">{pdfFile.name}</div>
                  <div className="text-xs text-ink-500">{formatBytes(pdfFile.size)}</div>
                </div>
                <button type="button" onClick={clearPdf} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-500 hover:bg-cream-200" aria-label="移除 PDF">
                  <X size={16} aria-hidden />
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => pdfInputRef.current?.click()} className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-ink-200 bg-white px-4 py-2 text-sm text-ink-700 hover:bg-cream-100">
                <Upload size={16} aria-hidden />选择 PDF
              </button>
            )}
            <p className="mt-3 text-xs leading-5 text-ink-500">仅支持包含可复制文本的 PDF，最大 25 MiB。扫描件和图片型 PDF 暂不支持 OCR。</p>
          </div>
        )}
        <input placeholder="标签（逗号分隔）" maxLength={2048} value={tags} onChange={(e) => setTags(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm disabled:bg-cream-100" />
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => void submit()} disabled={!canSubmit || submitting} className="min-h-[40px] bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50">{submitLabel}</button>
          {msg && <span role="status" className="text-sm text-ink-600">{msg}</span>}
        </div>
      </fieldset>
      <div>
        <h3 className="text-sm font-semibold mb-2">导入任务</h3>
        {jobsError && <div className="mb-3"><LoadError title="导入任务读取失败" message={jobsError} onRetry={() => void loadJobs()} /></div>}
        {jobs === null ? <Empty hint="正在读取导入任务…" /> : jobs.length === 0 ? <Empty hint="暂无导入任务" /> : (
          <div className="space-y-1.5">
            {jobs.map((j) => (
              <div key={j.id} className="flex items-start justify-between gap-3 border border-ink-100 rounded px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{j.title || j.uri || j.source}</div>
                  {j.status === 'failed' && j.errorMessage && <p role="alert" className="mt-1 break-words text-xs leading-5 text-red-600">{j.errorMessage}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {j.status !== 'done' && j.status !== 'failed' && <div className="w-24 h-1.5 bg-ink-100 rounded overflow-hidden"><div className="h-full bg-claude-orange" style={{ width: `${Math.min(100, Math.max(0, j.progressPct))}%` }} /></div>}
                  <span className={`text-xs px-1.5 py-0.5 rounded ${j.status === 'done' ? 'bg-emerald-100 text-emerald-700' : j.status === 'failed' ? 'bg-red-100 text-red-700' : 'bg-cream-100'}`}>{j.status}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SearchTab() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<RagSearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchRequests = useRef(createLatestRequestGuard());

  useEffect(() => () => searchRequests.current.cancel(), []);

  const search = async () => {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) return;
    const guard = searchRequests.current;
    const ticket = guard.begin();
    setBusy(true);
    setSearchError(null);
    try {
      const nextResults = await ragApi.retrieve(normalizedQuery, undefined, ticket.signal);
      if (guard.isCurrent(ticket)) setResults(nextResults);
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) setSearchError(errorText(error, '检索失败'));
    } finally {
      const isCurrent = guard.isCurrent(ticket);
      guard.finish(ticket);
      if (isCurrent) setBusy(false);
    }
  };

  const updateQuery = (value: string) => {
    searchRequests.current.cancel();
    setBusy(false);
    setSearchError(null);
    setResults([]);
    setQuery(value);
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <input placeholder="输入检索问句…" value={query} onChange={(e) => updateQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void search(); }} className="flex-1 border border-ink-200 rounded px-3 py-2 text-sm" />
        <button onClick={() => void search()} disabled={!query.trim() || busy} className="bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50">{busy ? '检索中…' : '检索'}</button>
      </div>
      {searchError && <LoadError title="知识库检索失败" message={searchError} onRetry={() => void search()} />}
      {results.map((r, i) => (
        <div key={`${r.docTitle}:${r.ordinal}:${i}`} className="border border-ink-100 rounded-lg p-3">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-medium">{r.docTitle} #{r.ordinal}</span>
            <span className="text-xs text-ink-500">相似度 {(r.score ?? 0).toFixed(3)}</span>
          </div>
          <p className="text-sm text-ink-700">{r.text}</p>
        </div>
      ))}
    </div>
  );
}

function Empty({ hint }: { hint: string }) {
  return <div className="py-10 text-center text-sm text-ink-400">{hint}</div>;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
