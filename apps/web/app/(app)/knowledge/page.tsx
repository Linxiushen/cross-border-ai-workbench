'use client';

import { useCallback, useEffect, useState } from 'react';
import { ragApi, ingestionApi, fmtDateTime } from '@/lib/api-ext';
import { confirmDialog } from '@/components/ui/confirm-dialog';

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
  const [docs, setDocs] = useState<any[]>([]);
  const load = useCallback(() => { ragApi.listDocs().then(setDocs).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const del = async (id: string) => { if (!(await confirmDialog({ title: '删除此文档?', body: '文档及其所有 chunks 将被永久删除,不可恢复。', confirmText: '删除', danger: true }))) return; await ragApi.deleteDoc(id); load(); };
  return docs.length === 0 ? <Empty hint="知识库为空，去「导入」添加" /> : (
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
            <td className="py-2 px-3 text-right"><button onClick={() => del(d.id)} className="text-xs text-red-600 hover:underline">删除</button></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function IngestTab() {
  const [mode, setMode] = useState<'text' | 'url' | 'pdf'>('text');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [jobs, setJobs] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => { ingestionApi.listJobs(20).then(setJobs).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [load]);

  const submit = async () => {
    setMsg(null);
    const tagArr = tags.split(',').map((s) => s.trim()).filter(Boolean);
    try {
      if (mode === 'text') {
        const r = await ragApi.ingestText(title || 'Untitled', content, tagArr);
        setMsg(`已导入 ${r.chunkCount} chunks`);
      } else if (mode === 'url') {
        await ingestionApi.ingestUrl(content, title || undefined, tagArr);
        setMsg('URL 任务已提交，后台处理中');
      } else {
        await ingestionApi.ingestPdf(content, title || undefined, tagArr);
        setMsg('PDF 任务已提交');
      }
      setContent(''); load();
    } catch (e: any) { setMsg(`失败: ${e.message}`); }
  };

  return (
    <div className="space-y-5">
      <div className="inline-flex border border-ink-200 rounded-lg overflow-hidden text-sm">
        {(['text', 'url', 'pdf'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={`px-4 py-1.5 ${mode === m ? 'bg-claude-orange text-white' : 'bg-white'}`}>{m === 'text' ? '粘贴文本' : m === 'url' ? '网页 URL' : 'PDF'}</button>
        ))}
      </div>
      <div className="space-y-3">
        <input placeholder="标题" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
        {mode === 'text' ? (
          <textarea placeholder="粘贴文本内容…" value={content} onChange={(e) => setContent(e.target.value)} rows={8} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
        ) : (
          <input placeholder={mode === 'url' ? 'https://...' : 'PDF presigned URL'} value={content} onChange={(e) => setContent(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
        )}
        <input placeholder="标签（逗号分隔）" value={tags} onChange={(e) => setTags(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
        <div className="flex items-center gap-3">
          <button onClick={submit} disabled={!content} className="bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50">导入</button>
          {msg && <span className="text-sm text-ink-600">{msg}</span>}
        </div>
      </div>
      {jobs.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold mb-2">导入任务</h3>
          <div className="space-y-1.5">
            {jobs.map((j) => (
              <div key={j.id} className="flex items-center justify-between border border-ink-100 rounded px-3 py-2 text-sm">
                <span>{j.title || j.uri || j.source}</span>
                <div className="flex items-center gap-2">
                  {j.status !== 'done' && j.status !== 'failed' && <div className="w-24 h-1.5 bg-ink-100 rounded overflow-hidden"><div className="h-full bg-claude-orange" style={{ width: `${j.progressPct}%` }} /></div>}
                  <span className={`text-xs px-1.5 py-0.5 rounded ${j.status === 'done' ? 'bg-emerald-100 text-emerald-700' : j.status === 'failed' ? 'bg-red-100 text-red-700' : 'bg-cream-100'}`}>{j.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SearchTab() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    try { setResults(await ragApi.retrieve(query)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <input placeholder="输入检索问句…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} className="flex-1 border border-ink-200 rounded px-3 py-2 text-sm" />
        <button onClick={search} disabled={!query || busy} className="bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50">{busy ? '检索中…' : '检索'}</button>
      </div>
      {results.map((r, i) => (
        <div key={i} className="border border-ink-100 rounded-lg p-3">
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
