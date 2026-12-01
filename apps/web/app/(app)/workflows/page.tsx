'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { workflowApi, WorkflowTemplate, fmtDate } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, EmptyState, LoadingRow, PageHeader, SectionTitle, Chip } from '@/components/ui/primitives';
import { WORKFLOW_TEMPLATES, WorkflowTemplateDef } from '@/lib/workflow-templates';

export default function WorkflowsListPage() {
  const router = useRouter();
  const [items, setItems] = useState<WorkflowTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [creating, setCreating] = useState<string | null>(null); // key in flight

  const refresh = useCallback(() => {
    setError(false);
    return workflowApi
      .list()
      .then(setItems)
      .catch((e) => { setError(true); console.error(e); })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const createFromTemplate = async (tpl: WorkflowTemplateDef | 'blank') => {
    setCreating(tpl === 'blank' ? 'blank' : tpl.key);
    try {
      const body = tpl === 'blank'
        ? {
            name: '新工作流',
            graph: {
              nodes: [{ id: 'n1', tool: 'product_research', input: { keyword_or_category: 'wireless earbuds', marketplace: 'US' }, position: { x: 80, y: 80 } }],
              edges: [],
            },
          }
        : { name: tpl.name, description: tpl.tagline, graph: tpl.graph };
      const wf = await workflowApi.create(body);
      router.push(`/workflows/${wf.id}`);
    } catch (e) {
      toast.error(friendlyError(e, '创建失败'));
      setCreating(null);
    }
  };

  const remove = async (e: React.MouseEvent, w: WorkflowTemplate) => {
    e.preventDefault();
    e.stopPropagation();
    if (!(await confirmDialog({ title: `删除工作流「${w.name}」?`, body: '该工作流及其编排将被删除,不可恢复。', confirmText: '删除', danger: true }))) return;
    try {
      await workflowApi.remove(w.id);
      setItems((prev) => prev.filter((x) => x.id !== w.id));
      toast.success('已删除');
    } catch (err) {
      toast.error(friendlyError(err));
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
      <PageHeader
        eyebrow="Automation"
        title="工作流"
        subtitle="连接能力，编排任务。把重复的工作交给自动化。"
        actions={<Button onClick={() => setPickerOpen(true)}>+ 新建工作流</Button>}
      />

      {/* ─── 专业模板:直接铺在页面上,不用打开模态 ─── */}
      <section className="mb-8">
        <SectionTitle
          title="从一个好流程开始"
          hint="为跨境业务准备的任务模板，按你的需求自由调整"
          actions={<span className="text-xs text-ink-400">共 {WORKFLOW_TEMPLATES.length} 个</span>}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {WORKFLOW_TEMPLATES.map((t) => (
            <TemplateCard
              key={t.key}
              tpl={t}
              loading={creating === t.key}
              disabled={creating !== null && creating !== t.key}
              onPick={() => createFromTemplate(t)}
            />
          ))}
        </div>
        <div className="mt-4 text-[11px] text-ink-400 flex items-center gap-2">
          <span className="w-1 h-1 bg-claude-orange rounded-full" />
          模板设计参考 Amazon Listing SOP (7 levers) · PPC 3-Phase Launch · Review Defense 24h
        </div>
      </section>

      {/* ─── 我的工作流 ─── */}
      <SectionTitle title="我的工作流" hint={items.length ? `共 ${items.length} 个` : undefined} />
      {loading && <LoadingRow />}

      {!loading && error && (
        <EmptyState
          icon="⚠️"
          title="加载失败"
          hint="无法获取工作流列表,请检查网络后重试。"
          action={<Button variant="secondary" onClick={() => { setLoading(true); refresh(); }}>重试</Button>}
        />
      )}

      {!loading && !error && items.length === 0 && (
        <EmptyState
          icon="🧩"
          title="还没有工作流"
          hint="挑一个亚马逊运营专业模板秒级开始,或从空白拉。"
          action={<Button onClick={() => setPickerOpen(true)}>选择模板</Button>}
        />
      )}

      {!loading && !error && items.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map((w) => (
            <Link key={w.id} href={`/workflows/${w.id}`} className="group relative">
              <Card interactive className="h-full p-6">
                <div className="flex items-start justify-between gap-2">
                  <div className="truncate text-lg font-semibold text-ink-900">{w.name}</div>
                  <button
                    onClick={(e) => remove(e, w)}
                    aria-label="删除工作流"
                    className="-mr-1 -mt-0.5 shrink-0 rounded-full p-2 text-sm text-ink-400 opacity-0 transition-opacity hover:text-red-500 focus:opacity-100 group-hover:opacity-100 max-md:opacity-100"
                  >
                    🗑
                  </button>
                </div>
                <div className="text-xs text-ink-500 mt-1 line-clamp-2">{w.description ?? '(无描述)'}</div>
                <div className="flex items-center gap-2 mt-4 text-xs text-ink-400">
                  <Chip tone="neutral">{w.graph?.nodes?.length ?? 0} 节点</Chip>
                  <Chip tone="neutral">{w.graph?.edges?.length ?? 0} 连线</Chip>
                  <span className="ml-auto">{fmtDate(w.updatedAt)}</span>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {pickerOpen && (
        <TemplatePicker
          onPick={(t) => { setPickerOpen(false); createFromTemplate(t); }}
          onClose={() => setPickerOpen(false)}
          creating={creating}
        />
      )}
    </main>
  );
}

// ───────────────────────────────────────────────────────────────
// Template picker —— 全屏模态,亚马逊卖家模板专卖店
// ───────────────────────────────────────────────────────────────
function TemplatePicker({
  onPick,
  onClose,
  creating,
}: {
  onPick: (t: WorkflowTemplateDef | 'blank') => void;
  onClose: () => void;
  creating: string | null;
}) {
  return (
    <div
      className="fixed inset-0 z-50 bg-ink-900/40 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-up"
      onClick={onClose}
    >
      <div
        className="material-card flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-[28px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-cream-400 flex items-start justify-between">
          <div>
            <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 mb-1 inline-flex items-center gap-2">
              <span className="w-1 h-1 bg-claude-orange rounded-full" />
              Templates · 工作流模板
            </div>
            <h2 className="font-serif text-2xl text-ink-900">
              挑一个专业模板开始<span className="text-claude-orange">.</span>
            </h2>
            <p className="text-sm text-ink-500 mt-1">基于 2026 亚马逊卖家 SOP 综合最佳实践</p>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭"
            className="p-2 -m-2 text-ink-400 hover:text-ink-700 text-lg leading-none transition-colors"
          >
            ✕
          </button>
        </div>

        <div className="overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Blank — 老用户快速入口,虚线边区分 */}
          <button
            onClick={() => onPick('blank')}
            disabled={creating !== null}
            className="group relative text-left bg-white border border-dashed border-cream-400 rounded-xl p-5 overflow-hidden
                       transition-all duration-200
                       hover:border-claude-300 hover:-translate-y-[1px] hover:shadow-soft
                       disabled:opacity-50 disabled:cursor-not-allowed
                       focus-visible:outline-none focus-visible:shadow-ringClaude"
          >
            <div className="flex items-center justify-between mb-2">
              <Chip tone="neutral">空白</Chip>
              <span className="text-[10px] text-ink-400 font-mono">1 节点</span>
            </div>
            <h3 className="font-serif text-lg text-ink-900">从零开始</h3>
            <p className="text-xs text-ink-500 mt-1">熟手快速拖拽自己的 pipeline</p>
            {creating === 'blank' && <LoadingOverlay />}
          </button>

          {WORKFLOW_TEMPLATES.map((t) => (
            <TemplateCard
              key={t.key}
              tpl={t}
              loading={creating === t.key}
              disabled={creating !== null && creating !== t.key}
              onPick={() => onPick(t)}
            />
          ))}
        </div>

        <div className="px-6 py-3 border-t border-cream-400 text-[11px] text-ink-400 flex items-center gap-2">
          <span className="w-1 h-1 bg-claude-orange rounded-full" />
          模板设计参考 Amazon Listing SOP (7 levers) · PPC 3-Phase Launch · Review Defense 24h · 2026 综合最佳实践
        </div>
      </div>
    </div>
  );
}

function TemplateCard({
  tpl,
  loading,
  disabled,
  onPick,
}: {
  tpl: WorkflowTemplateDef;
  loading: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const catTone: Record<WorkflowTemplateDef['category'], 'orange' | 'success' | 'warn' | 'danger' | 'neutral'> = {
    '上架': 'orange',
    '日常运营': 'neutral',
    '优化': 'success',
    '风险': 'danger',
    '增长': 'warn',
  };
  return (
    <button
      onClick={onPick}
      disabled={disabled || loading}
      className={`group relative overflow-hidden rounded-[24px] border border-white/80 p-6 text-left shadow-soft ${tpl.category === '上架' ? 'tone-lavender' : tpl.category === '日常运营' ? 'tone-butter' : tpl.category === '优化' ? 'tone-mint' : tpl.category === '风险' ? 'tone-peach' : 'tone-lavender'}
                 transition-all duration-200
                 hover:border-claude-300 hover:-translate-y-[1px] hover:shadow-lift
                 disabled:opacity-50 disabled:cursor-not-allowed
                 focus-visible:outline-none focus-visible:shadow-ringClaude`}
    >
      <div className="flex items-center justify-between mb-2">
        <Chip tone={catTone[tpl.category]}>{tpl.category}</Chip>
        <span className="text-[10px] text-ink-400 font-mono">
          {tpl.graph.nodes.length} 节点 · {tpl.graph.edges.length} 连线
        </span>
      </div>
      <h3 className="text-lg font-semibold leading-snug text-ink-900">{tpl.name}</h3>
      <p className="text-sm text-ink-600 mt-2 leading-relaxed">{tpl.tagline}</p>
      <div className="mt-3 pt-3 border-t border-cream-400/50 text-xs space-y-1">
        <div className="text-ink-500">
          <span className="text-ink-400">适用 ·</span> {tpl.fit}
        </div>
        <div className="text-ink-400">
          <span className="text-ink-400">耗时 ·</span> {tpl.duration}
        </div>
      </div>
      {loading && <LoadingOverlay />}
    </button>
  );
}

function LoadingOverlay() {
  return (
    <div className="absolute inset-0 bg-cream-50/85 backdrop-blur-[1px] flex items-center justify-center">
      <div className="inline-flex items-center gap-2 text-sm text-ink-700">
        <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
          <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        </svg>
        创建中…
      </div>
    </div>
  );
}
