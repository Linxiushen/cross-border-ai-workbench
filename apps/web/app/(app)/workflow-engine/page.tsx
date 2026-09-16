'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { workflowEngineApi, fmtDateTime } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { SkeletonTable } from '@/components/ui/skeleton';

const STATUS_COLOR: Record<string, string> = {
  draft: 'bg-cream-200 text-ink-600',
  active: 'bg-emerald-100 text-emerald-700',
  paused: 'bg-amber-100 text-amber-700',
  archived: 'bg-ink-100 text-ink-400',
};
const RUN_COLOR: Record<string, string> = {
  succeeded: 'text-emerald-700',
  failed: 'text-red-600',
  running: 'text-blue-600',
  timeout: 'text-amber-600',
};

export default function WorkflowEngineListPage() {
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    workflowEngineApi.list().then(setWorkflows).catch(() => {}).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-semibold mb-1">自动化工作流</h1>
          <p className="text-sm text-ink-600">可视化编排多步任务，定时 / 触发执行</p>
        </div>
        <button onClick={() => setCreating(true)} className="bg-claude-orange text-white px-4 py-2.5 rounded-md text-sm min-h-[44px] self-start sm:self-auto">+ 新建工作流</button>
      </div>

      {loading ? <SkeletonTable rows={4} cols={3} /> : workflows.length === 0 ? (
        <EmptyState
          variant="card"
          icon={<EmptyInbox />}
          title="还没有工作流"
          description='把"选品→出图→写 listing→发布"串成一键自动化,定时或触发执行'
          action={{ label: '创建第一个', onClick: () => setCreating(true) }}
        />
      ) : (
        <div className="space-y-2">
          {workflows.map((w) => (
            <Link key={w.id} href={`/workflow-engine/${w.id}`} className="block border border-ink-100 rounded-lg p-4 hover:border-claude-orange transition-colors">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium flex items-center gap-2">
                    {w.name}
                    <span className={`text-xs px-1.5 py-0.5 rounded ${STATUS_COLOR[w.status] ?? ''}`}>{w.status}</span>
                  </div>
                  {w.description && <div className="text-sm text-ink-500 mt-0.5">{w.description}</div>}
                </div>
                <div className="text-right text-xs text-ink-500">
                  {w.lastRunAt ? (
                    <>上次运行 {fmtDateTime(w.lastRunAt)}<br /><span className={RUN_COLOR[w.lastRunStatus] ?? ''}>{w.lastRunStatus ?? '—'}</span></>
                  ) : '从未运行'}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      {creating && <CreateModal onClose={() => setCreating(false)} onCreated={() => { setCreating(false); load(); }} />}
    </div>
  );
}

function CreateModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState<'agentic_listing' | 'blank' | 'research_to_listing' | 'daily_inventory'>('agentic_listing');
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      await workflowEngineApi.create({ name, description, definition: TEMPLATES[template] });
      onCreated();
    } catch (e: any) { toast.error(friendlyError(e)); setBusy(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-xl p-6 w-full max-w-[92vw] sm:max-w-lg" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold text-lg mb-4">新建工作流</h2>
        <div className="space-y-3">
          <input placeholder="名称" value={name} onChange={(e) => setName(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <input placeholder="描述（可选）" value={description} onChange={(e) => setDescription(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <div>
            <label className="text-sm text-ink-600 mb-1 block">起始模板</label>
            <div className="space-y-1.5">
              {([
                ['agentic_listing', '🤖 智能选品文案 (Agentic)', 'plan → agent_loop(检索) → llm_generate → critic'],
                ['blank', '空白', '从零开始拖拽节点'],
                ['research_to_listing', '选品→Listing', 'knowledge_search → listing_generate → image_generate'],
                ['daily_inventory', '每日库存巡检', 'amazon_sync → 缺货检测 → 邮件提醒'],
              ] as const).map(([key, title, desc]) => (
                <label key={key} className={`flex items-start gap-2 p-2 rounded border cursor-pointer ${template === key ? 'border-claude-orange bg-cream-50' : 'border-ink-200'}`}>
                  <input type="radio" checked={template === key} onChange={() => setTemplate(key)} className="mt-1 accent-claude-orange" />
                  <div>
                    <div className="text-sm font-medium">{title}</div>
                    <div className="text-xs text-ink-500">{desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onClose} className="text-sm text-ink-500 px-3 py-1.5">取消</button>
          <button onClick={create} disabled={!name || busy} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">{busy ? '创建中…' : '创建'}</button>
        </div>
      </div>
    </div>
  );
}

const TEMPLATES: Record<string, any> = {
  blank: { nodes: [{ id: 'start', type: 'manual_input', label: '输入', params: {} }], edges: [] },
  agentic_listing: {
    nodes: [
      { id: 'plan_1', type: 'plan', label: '规划', params: { goal: '为「{{inputs.product}}」做上架调研与文案计划', maxSteps: 5 } },
      { id: 'agent_1', type: 'agent_loop', label: '调研 Agent', params: { goal: '调研「{{inputs.product}}」的核心卖点、目标人群与竞品差异', tools: ['knowledge_search'], maxSteps: 5, model: 'sonnet' } },
      { id: 'draft_1', type: 'llm_generate', label: '生成文案', params: { system: '你是资深 Amazon Listing 文案,输出高转化标题+5条 bullets。', prompt: '根据调研结果为「{{inputs.product}}」撰写 Listing 文案。\n调研:{{agent_1.outputs.answer}}' } },
      { id: 'critic_1', type: 'critic', label: '审查', params: { content: '{{draft_1.outputs.text}}', rubric: '合规、卖点清晰、无夸大宣传', passThreshold: 7 } },
    ],
    edges: [{ from: 'plan_1', to: 'agent_1' }, { from: 'agent_1', to: 'draft_1' }, { from: 'draft_1', to: 'critic_1' }],
    inputs: { product: { type: 'string', required: true, description: '产品名 / 关键词' } },
  },
  research_to_listing: {
    nodes: [
      { id: 'research', type: 'knowledge_search', label: '选品调研', params: { query: '{{inputs.keyword}} 竞品与卖点', top_k: 5 } },
      { id: 'listing', type: 'listing_generate', label: 'Listing 生成', params: { category: '{{inputs.keyword}}', marketplace: 'US' } },
      { id: 'image', type: 'image_generate', label: 'AI 出图', params: { feature_code: 'v01_ai_model', prompt: '{{inputs.keyword}} product photo' } },
    ],
    edges: [{ from: 'research', to: 'listing' }, { from: 'listing', to: 'image' }],
    inputs: { keyword: { type: 'string', required: true, description: '产品关键词' } },
  },
  daily_inventory: {
    nodes: [
      { id: 'sync', type: 'amazon_sync_inventory', label: '同步库存', params: { account_id: '{{inputs.accountId}}' } },
      { id: 'notify', type: 'email_send', label: '缺货提醒', params: { subject: '库存预警', body: '检测到缺货风险 SKU', severity: 'warning' } },
    ],
    edges: [{ from: 'sync', to: 'notify' }],
    inputs: { accountId: { type: 'string', required: true } },
  },
};
