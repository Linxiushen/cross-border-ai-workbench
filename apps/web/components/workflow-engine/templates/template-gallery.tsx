'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { workflowEngineApi, type WfTemplateSummary, type WfTemplateDetail } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { TemplateCard } from './template-card';
import { EmptyState, EmptySearch } from '@/components/ui/empty-state';
import { SkeletonCard } from '@/components/ui/skeleton';

/**
 * 模板 Gallery —— 主组件。
 *
 * Left rail: category 过滤 + 搜索框
 * Main: 模板卡片网格(2-3 列响应式)
 * Modal: Preview DAG json + Clone 表单(命名 + 描述,提交后跳到 builder)
 */

const CATEGORY_LABEL: Record<string, string> = {
  listing: 'Listing',
  ppc: 'PPC 广告',
  voc: 'VOC 评论',
  inventory: '库存',
  opportunity: '选品',
  profit: '利润',
  compliance: '合规',
  onboarding: '引导',
};

export function TemplateGallery() {
  const [templates, setTemplates] = useState<WfTemplateSummary[]>([]);
  const [cats, setCats] = useState<Array<{ key: string; count: number }>>([]);
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [cloning, setCloning] = useState<WfTemplateSummary | null>(null);
  const [cloneBusy, setCloneBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, categories] = await Promise.all([
        workflowEngineApi.templates.list(),
        workflowEngineApi.templates.categories(),
      ]);
      setTemplates(list);
      setCats(categories);
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (activeCat && t.category !== activeCat) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.shortDescription.toLowerCase().includes(q) ||
        t.tags.some((x) => x.toLowerCase().includes(q))
      );
    });
  }, [templates, activeCat, search]);

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold mb-1">工作流模板</h1>
        <p className="text-sm text-ink-600">10 个生产级开箱即用模板,一键克隆到你的租户后再调参</p>
      </div>

      <div className="grid grid-cols-12 gap-6">
        {/* Left rail */}
        <aside className="col-span-3 space-y-4 sticky top-4 self-start">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索模板名 / 标签…"
            aria-label="搜索工作流模板名称或标签"
            className="w-full border border-cream-400 rounded px-3 py-2 text-sm focus:outline-none focus:border-claude-orange"
          />
          <div className="space-y-1">
            <button
              onClick={() => setActiveCat(null)}
              className={`w-full text-left px-3 py-1.5 rounded text-sm transition-colors ${
                !activeCat ? 'bg-cream-100 text-ink-900 font-medium' : 'text-ink-600 hover:bg-cream-50'
              }`}
            >
              全部 <span className="text-ink-400 ml-1">({templates.length})</span>
            </button>
            {cats.map((c) => (
              <button
                key={c.key}
                onClick={() => setActiveCat(c.key)}
                className={`w-full text-left px-3 py-1.5 rounded text-sm transition-colors ${
                  activeCat === c.key ? 'bg-cream-100 text-ink-900 font-medium' : 'text-ink-600 hover:bg-cream-50'
                }`}
              >
                {CATEGORY_LABEL[c.key] ?? c.key} <span className="text-ink-400 ml-1">({c.count})</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Grid */}
        <main className="col-span-9">
          {loading ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <SkeletonCard />
              <SkeletonCard />
              <SkeletonCard />
              <SkeletonCard />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              variant="card"
              icon={<EmptySearch />}
              title="没有匹配的模板"
              description="换个分类或关键词试试,或者从空白模板开始自己搭一个"
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filtered.map((t) => (
                <TemplateCard
                  key={t.key}
                  template={t}
                  onPreview={() => setPreviewing(t.key)}
                  onClone={() => setCloning(t)}
                  busy={cloneBusy && cloning?.key === t.key}
                />
              ))}
            </div>
          )}
        </main>
      </div>

      {previewing && <PreviewModal templateKey={previewing} onClose={() => setPreviewing(null)} />}
      {cloning && (
        <CloneModal
          template={cloning}
          busy={cloneBusy}
          onClose={() => !cloneBusy && setCloning(null)}
          onClone={async (name, description) => {
            setCloneBusy(true);
            try {
              const r = await workflowEngineApi.templates.clone(cloning.key, { name, description });
              toast.success('已克隆,跳转到 builder…');
              setCloning(null);
              // Defer router import — use raw window.location to avoid extra hook
              window.location.href = `/workflow-engine/${r.id}`;
            } catch (e: any) {
              toast.error(friendlyError(e));
              setCloneBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}

function PreviewModal({ templateKey, onClose }: { templateKey: string; onClose: () => void }) {
  const [detail, setDetail] = useState<WfTemplateDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    workflowEngineApi.templates
      .preview(templateKey)
      .then(setDetail)
      .catch((e) => setErr(friendlyError(e)));
  }, [templateKey]);

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
        <header className="px-5 py-4 border-b border-cream-200 flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-lg">{detail?.name ?? '加载中…'}</h2>
            {detail && <p className="text-xs text-ink-500 mt-0.5">{detail.longDescription}</p>}
          </div>
          <button onClick={onClose} className="text-ink-500 hover:text-ink-900 text-xl leading-none">×</button>
        </header>
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {err && <div className="text-red-600 text-sm">{err}</div>}
          {detail && (
            <>
              <section>
                <h3 className="text-xs font-semibold text-ink-500 uppercase mb-2">节点 ({detail.definition.nodes.length})</h3>
                <div className="grid grid-cols-2 gap-1.5">
                  {detail.definition.nodes.map((n: any) => (
                    <div key={n.id} className="text-xs px-2 py-1.5 bg-cream-50 border border-cream-200 rounded">
                      <span className="font-mono text-ink-700">{n.id}</span>
                      <span className="text-ink-400 mx-1">·</span>
                      <span className="text-claude-orange">{n.type}</span>
                      {n.label && <div className="text-ink-500 mt-0.5 truncate">{n.label}</div>}
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <h3 className="text-xs font-semibold text-ink-500 uppercase mb-2">边 ({detail.definition.edges.length})</h3>
                <pre className="bg-ink-900 text-cream-100 rounded p-3 text-[11px] font-mono overflow-x-auto max-h-48">
                  {detail.definition.edges
                    .map((e: any) => `${e.from} → ${e.to}${e.when ? `   [when: ${e.when}]` : ''}`)
                    .join('\n')}
                </pre>
              </section>
              <section>
                <h3 className="text-xs font-semibold text-ink-500 uppercase mb-2">完整 JSON</h3>
                <pre className="bg-ink-900 text-cream-100 rounded p-3 text-[11px] font-mono overflow-x-auto max-h-72">
                  {JSON.stringify(detail.definition, null, 2)}
                </pre>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CloneModal({
  template,
  busy,
  onClose,
  onClone,
}: {
  template: WfTemplateSummary;
  busy: boolean;
  onClose: () => void;
  onClone: (name: string, description: string) => void | Promise<void>;
}) {
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.shortDescription);

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl p-6 w-full max-w-[92vw] sm:max-w-md" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold text-lg mb-1">克隆模板</h2>
        <p className="text-xs text-ink-500 mb-4">将「{template.name}」复制到你的租户,创建后跳到 builder 调参再激活。</p>
        <div className="space-y-3">
          <label className="block">
            <span className="text-xs text-ink-500">工作流名称</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full mt-1 border border-cream-400 rounded px-3 py-2 text-sm focus:outline-none focus:border-claude-orange"
            />
          </label>
          <label className="block">
            <span className="text-xs text-ink-500">描述</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="w-full mt-1 border border-cream-400 rounded px-3 py-2 text-sm focus:outline-none focus:border-claude-orange"
            />
          </label>
        </div>
        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onClose} disabled={busy} className="text-sm text-ink-500 px-3 py-1.5 disabled:opacity-50">取消</button>
          <button
            onClick={() => onClone(name, description)}
            disabled={busy || !name.trim()}
            className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50"
          >
            {busy ? '克隆中…' : '克隆并打开'}
          </button>
        </div>
      </div>
    </div>
  );
}
