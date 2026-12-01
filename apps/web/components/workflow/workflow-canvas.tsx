'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow, ReactFlowProvider, addEdge, applyNodeChanges, applyEdgeChanges,
  Background, Controls, MiniMap, Handle, Position,
  type Node, type Edge, type Connection, type NodeChange, type EdgeChange, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

interface ToolNodeData extends Record<string, unknown> {
  tool: string;
  label: string;
  input: Record<string, any>;
}

interface Props {
  initialNodes?: Node<ToolNodeData>[];
  initialEdges?: Edge[];
  onChange?: (graph: { nodes: any[]; edges: any[] }) => void;
}

/**
 * 工具库(Toolbox) —— 22 个"意图驱动"的节点 preset,全部由后端实际支持的 6 个底层工具支撑。
 *
 * 设计依据(n8n + Dify + Coze 行业惯例):
 *   - 节点按类别分组:AI 智能 / 智能子助手 / 记忆;每类有颜色 + 简介
 *   - 不是干瘪的"召唤子助手"——而是"调研:竞品深挖"、"撰稿:差评 24h 回复"这类**意图明确的预设**
 *   - 每个 preset 自带专业 prompt(基于 Amazon SOP),用户拖进去就有可执行起点
 *   - 顶部搜索框跨类别筛选
 *
 * 任何 preset 的 `code` 字段必须是 6 个真实后端工具之一,否则节点跑不起来。
 */
export type ToolCategory = 'ai' | 'agent' | 'memory';

export interface ToolEntry {
  /** 调色板内唯一 id */
  id: string;
  /** 真实后端工具(必须是已支持的 6 个之一) */
  code: 'product_research' | 'image_generate' | 'listing_generate' | 'memory_save' | 'memory_recall' | 'spawn_subagent';
  /** 调色板 + 节点显示名 */
  label: string;
  /** 一行场景说明 */
  hint: string;
  /** 拖入时自动填好的输入(用户可改) */
  preset?: Record<string, any>;
  /** 用于分组 */
  category: ToolCategory;
}

const CATEGORY_META: Record<ToolCategory, { label: string; color: string; hint: string }> = {
  ai:     { label: 'AI 智能',       color: '#0F8F6F', hint: '选品 / 出图 / Listing —— 内容生成主力军' },
  agent:  { label: '智能子助手',     color: '#7c3aed', hint: '研究 / 评审 / 撰稿 / 翻译 —— 带预设 prompt 的专家 agent' },
  memory: { label: '长期记忆',       color: '#0d9488', hint: 'KPI / 基线 / 日报 —— 跨次运行的工作记忆' },
};

export const TOOL_LIBRARY: ToolEntry[] = [
  // ── 🧠 AI 智能 ──
  {
    id: 'product_research', code: 'product_research', category: 'ai',
    label: '选品调研', hint: '聚合 Amazon / TikTok / Temu 多平台数据,识别爆款',
    preset: { keyword_or_category: '', marketplace: 'US' },
  },
  {
    id: 'listing_generate', code: 'listing_generate', category: 'ai',
    label: 'Listing 撰写', hint: '高转化标题 + 5 bullets + Description + Search Terms',
    preset: { category: '', marketplace: 'US', brand: '' },
  },
  {
    id: 'image_generate_hero', code: 'image_generate', category: 'ai',
    label: '主图(白底 Hero)', hint: '合规清晰、品牌干净 —— Amazon 主图首选',
    preset: { feature_code: 'v03_compose_scene', prompt: 'product main image, pure white background #FFFFFF, studio lighting, hero shot, sharp focus, no shadow', market: 'us' },
  },
  {
    id: 'image_generate_lifestyle', code: 'image_generate', category: 'ai',
    label: '场景图(Lifestyle)', hint: '人物使用场景,A+ 与广告素材通用',
    preset: { feature_code: 'v03_compose_scene', prompt: 'product in lifestyle scene with model, soft natural morning light, urban / home / outdoor context', market: 'us' },
  },
  {
    id: 'image_generate_a_plus', code: 'image_generate', category: 'ai',
    label: 'A+ 模块图', hint: 'A+ Content 信息图、对比图、卖点突出',
    preset: { feature_code: 'v03_compose_scene', prompt: 'Amazon A+ Content info graphic, feature callouts, comparison overlay, brand colors', market: 'us' },
  },

  // ── 🤖 智能子助手 ──
  {
    id: 'researcher_competitor', code: 'spawn_subagent', category: 'agent',
    label: '调研 · 竞品深挖', hint: 'BSR Top 5 对标 → 找你 listing 的漏点',
    preset: { kind: 'researcher', task: '深挖给定品类 BSR Top 5 竞品:主图风格 / 首屏 5 条 bullets 卖点 / A+ 模块 / 价格带 / 评论速度 / Q&A 高频问题。指出我方 listing 的 3 个最大漏点(在 7 杠杆里:主图 / 第一屏 bullets / Q&A / A+ / 价格 / 评价 / 风险信号)。' },
  },
  {
    id: 'researcher_keywords', code: 'spawn_subagent', category: 'agent',
    label: '调研 · 关键词', hint: '锁主词 + 长尾 + 竞品 ASIN(用于 PPC)',
    preset: { kind: 'researcher', task: '基于调研结果,锁定 3-4 个主关键词(高搜索量 + 合理竞争度)、5 个长尾词、前 5 名竞品 ASIN(用于 PPC 商品定向)。返回 JSON: { primary_kw[], long_tail[], competitor_asins[] }。' },
  },
  {
    id: 'researcher_review_roots', code: 'spawn_subagent', category: 'agent',
    label: '调研 · 差评根因', hint: '聚类 ≤3 星评论,定位质量/物流/期望落差',
    preset: { kind: 'researcher', task: '把过去 30 天 ≤3 星评论按 ASIN 分组,标:星级、verified、提到的具体问题、情感词。再聚类成根因:质量缺陷 / 物流 / 期望落差 / 使用方式不清 / 竞品对比。每根因给出受影响 SKU 数和频次。' },
  },
  {
    id: 'researcher_daily_audit', code: 'spawn_subagent', category: 'agent',
    label: '调研 · 日报巡检', hint: '昨日 PPC / 库存 / BSR 异常 5 条 action',
    preset: { kind: 'researcher', task: '抽取昨日数据:1) 哪些 campaign 预算溢出 / 没用完 2) 哪些 search term ACoS > 100% 应转负向 3) 哪些 ASIN 库存周转 < 14 天 4) BSR 是否波动 > 30 名。按紧急度给 5 条 action item。' },
  },
  {
    id: 'researcher_competitor_clone', code: 'spawn_subagent', category: 'agent',
    label: '调研 · 爆款差异化', hint: '锁一个 BSR 飙升 ASIN,挖它**没做好**的角度',
    preset: { kind: 'researcher', task: '锁定目标 ASIN,深挖:它解决的核心痛点是什么 / 它的差评在抱怨什么(=你的差异化机会)/ 哪个细分人群被它服务得不够。给出 3 个**它没做好**的差异化角度。' },
  },
  {
    id: 'critic_listing_compliance', code: 'spawn_subagent', category: 'agent',
    label: '评审 · Listing 合规', hint: '抓夸大宣传 / 医疗违禁词 / 虚假对比',
    preset: { kind: 'critic', task: '审查 Listing 文案:夸大宣传、医疗保健违禁词、虚假对比、品牌冒用风险、专利侵权风险。逐条标记并给出合规改写建议。' },
  },
  {
    id: 'critic_ppc_noise', code: 'spawn_subagent', category: 'agent',
    label: '评审 · PPC 决策', hint: '过滤单日噪音,只保留 ≥7 天趋势信号',
    preset: { kind: 'critic', task: '审查上一节点给的 PPC 调整建议是否有数据支撑、是否过度反应(单日波动 vs ≥7 天趋势)。剔除噪音,保留确凿信号。' },
  },
  {
    id: 'critic_leak_roi', code: 'spawn_subagent', category: 'agent',
    label: '评审 · 漏点 ROI 排序', hint: '可改 vs 不可改,按 ROI 排前 3',
    preset: { kind: 'critic', task: '审查竞品对标给出的漏点是否真的可改(不是"评论数少"这种短期无解),按 ROI 给 3 个改动排序:改动成本 / 预期 CTR/CVR 提升 / 验证周期。' },
  },
  {
    id: 'writer_review_reply', code: 'spawn_subagent', category: 'agent',
    label: '撰稿 · 差评 24h 回复', hint: '品牌口吻 + 承认问题 + ≤80 字 + 合规',
    preset: { kind: 'writer', task: '为给定差评写一份**品牌口吻**的 24h 公开回复:承认问题(不甩锅)+ 具体补救动作 + 提供联系渠道。≤80 字,符合 Amazon 政策(不能要求改评、不能补偿换评)。' },
  },
  {
    id: 'writer_a_plus_copy', code: 'spawn_subagent', category: 'agent',
    label: '撰稿 · A+ 模块文案', hint: '7 个 A+ 模块的完整脚本',
    preset: { kind: 'writer', task: '为给定产品写 A+ Content 7 个模块文案脚本:品牌故事 + 核心场景 + 3 个卖点对比图配文 + 规格表 + Q&A。每模块字数符合 A+ 限制。' },
  },
  {
    id: 'writer_email_marketing', code: 'spawn_subagent', category: 'agent',
    label: '撰稿 · 邮件营销', hint: '订单跟进 / 新品宣发 / 复购邀请',
    preset: { kind: 'writer', task: '写一封营销邮件:主题、preheader、正文(≤150 字)、CTA。语气见上下文,合规(无诱导评论、无恶意主题行、无虚假紧迫)。' },
  },
  {
    id: 'translator_zh', code: 'spawn_subagent', category: 'agent',
    label: '翻译 · 英 → 中(本地化)', hint: '不直译,保留品牌语气和 Amazon 字数',
    preset: { kind: 'translator', task: '把英文 Listing / 邮件翻译成中文。本地化(不直译)、保留品牌语气、长度匹配 Amazon 字数限制。' },
  },
  {
    id: 'translator_multi', code: 'spawn_subagent', category: 'agent',
    label: '翻译 · 多市场本地化', hint: 'DE / ES / JP / FR 一次出,带文化禁忌',
    preset: { kind: 'translator', task: '把英文内容本地化到 DE、ES、JP、FR 四个市场。每个市场注意:文化禁忌、计量单位、地址格式、合规词汇、Amazon 各国 listing 字数限制。' },
  },

  // ── 💾 长期记忆 ──
  {
    id: 'memory_save_kpi', code: 'memory_save', category: 'memory',
    label: '锁定 · KPI 目标', hint: '上架/优化目标,后续巡检对照',
    preset: { key: 'kpi_<replace>', value: 'Phase 1 目标:首 4-8 周 ACoS ≤ 60%、评论 ≥ 20、BSR < Top 100。第 30 天复盘搜索词、剪掉 ACoS > 100% 的 term。', category: 'launch_plan' },
  },
  {
    id: 'memory_save_baseline', code: 'memory_save', category: 'memory',
    label: '保存 · Listing 基线', hint: '改前 7 天 CTR / CVR / 排名,6-12 周复测',
    preset: { key: 'baseline_<replace>', value: '改动前 7 天:CTR / CVR / 主词排名 (填入实际数值)。改动后 6-12 周复测,只看趋势不看单日。', category: 'optimization_log' },
  },
  {
    id: 'memory_save_daily', code: 'memory_save', category: 'memory',
    label: '保存 · 日报', hint: '把今日巡检结论存到 daily_log',
    preset: { key: 'daily_memo_<date>', value: '今日 action items(由上一节点裁剪后给出)+ 执行人 + 验证时间。', category: 'daily_log' },
  },
  {
    id: 'memory_recall_kpi', code: 'memory_recall', category: 'memory',
    label: '回忆 · 锁定的 KPI', hint: '拉出上架计划用于今日对照',
    preset: { category: 'launch_plan', search: 'ACoS BSR 评论' },
  },
  {
    id: 'memory_recall_baseline', code: 'memory_recall', category: 'memory',
    label: '回忆 · 旧基线', hint: '拉出 Listing 改前的 CTR/CVR/排名',
    preset: { category: 'optimization_log', search: '' },
  },
];

// 长文本字段用 textarea
const LONG_FIELDS = new Set(['prompt', 'task', 'value', 'search']);

const FIELDS_BY_TOOL: Record<string, Array<{ key: string; placeholder?: string }>> = {
  product_research: [{ key: 'keyword_or_category', placeholder: 'e.g. wireless earbuds' }, { key: 'marketplace', placeholder: 'US' }],
  image_generate: [{ key: 'feature_code', placeholder: 'v03_compose_scene' }, { key: 'prompt' }, { key: 'market', placeholder: 'us' }],
  listing_generate: [{ key: 'category' }, { key: 'marketplace', placeholder: 'US' }, { key: 'brand' }],
  memory_save: [{ key: 'key' }, { key: 'value' }, { key: 'category' }],
  memory_recall: [{ key: 'category', placeholder: 'preference' }, { key: 'search' }],
  spawn_subagent: [{ key: 'kind', placeholder: 'researcher|writer|critic|translator' }, { key: 'task' }],
};

// ─── 自定义节点：带左右连接点、选中高亮、参数概览 ───
function ToolNode({ data, selected }: NodeProps) {
  const d = data as ToolNodeData;
  const filled = Object.values(d.input ?? {}).filter((v) => v !== '' && v != null).length;
  const total = (FIELDS_BY_TOOL[d.tool] ?? []).length;
  return (
    <div
      className={`material-card min-w-[180px] rounded-[20px] border px-4 py-3 transition-colors ${d.tool === 'spawn_subagent' ? 'tone-lavender' : d.tool === 'image_generate' ? 'tone-peach' : d.tool.startsWith('memory') ? 'tone-butter' : 'tone-mint'} ${
        selected ? 'border-claude-500 ring-2 ring-claude-200' : 'border-cream-400'
      }`}
    >
      <Handle type="target" position={Position.Left} className="!w-2 !h-2 !bg-claude-400 !border-white" />
      <div className="text-[9px] uppercase tracking-wider text-ink-400 font-mono">{d.tool}</div>
      <div className="text-sm font-medium text-ink-900 leading-tight mt-0.5">{d.label}</div>
      {total > 0 && (
        <div className={`text-[10px] mt-1 ${filled < total ? 'text-amber-600' : 'text-ink-400'}`}>
          {filled}/{total} 参数{filled < total ? ' ·待填' : ''}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="!w-2 !h-2 !bg-claude-400 !border-white" />
    </div>
  );
}

const NODE_TYPES = { tool: ToolNode };

/** DFS 检测有向环 */
function hasCycle(nodeIds: string[], edges: Edge[]): boolean {
  const adj = new Map<string, string[]>();
  nodeIds.forEach((id) => adj.set(id, []));
  edges.forEach((e) => adj.get(e.source)?.push(e.target));
  const state = new Map<string, number>(); // 0=未访,1=在栈,2=完成
  const dfs = (u: string): boolean => {
    state.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      if (state.get(v) === 1) return true;
      if (!state.get(v) && dfs(v)) return true;
    }
    state.set(u, 2);
    return false;
  };
  for (const id of nodeIds) if (!state.get(id) && dfs(id)) return true;
  return false;
}

function CanvasInner({ initialNodes = [], initialEdges = [], onChange }: Props) {
  // 规范化:统一成自定义 'tool' 节点(去掉旧的内联 style)
  const [nodes, setNodes] = useState<Node<ToolNodeData>[]>(() =>
    initialNodes.map((n) => ({ ...n, type: 'tool', style: undefined })),
  );
  const [edges, setEdges] = useState<Edge[]>(initialEdges);
  const [selected, setSelected] = useState<string | null>(null);
  // 工具库搜索 + 折叠类别(支持 20+ 节点时不打架)
  const [paletteQuery, setPaletteQuery] = useState('');
  const [collapsedCats, setCollapsedCats] = useState<Set<ToolCategory>>(new Set());
  // 无限画布:工具库改成可收起的浮层(默认开),收起后画布全幅无遮挡
  const [paletteOpen, setPaletteOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 640);

  const filteredEntries = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return TOOL_LIBRARY;
    return TOOL_LIBRARY.filter(
      (t) =>
        t.label.toLowerCase().includes(q) ||
        t.hint.toLowerCase().includes(q) ||
        t.code.toLowerCase().includes(q),
    );
  }, [paletteQuery]);

  const entriesByCat = useMemo(() => {
    const m = new Map<ToolCategory, ToolEntry[]>();
    for (const e of filteredEntries) {
      if (!m.has(e.category)) m.set(e.category, []);
      m.get(e.category)!.push(e);
    }
    return m;
  }, [filteredEntries]);

  const toggleCat = (c: ToolCategory) => {
    setCollapsedCats((prev) => {
      const n = new Set(prev);
      n.has(c) ? n.delete(c) : n.add(c);
      return n;
    });
  };

  // 单一数据源:任何节点/边变化都向上同步(修复加节点/连线/改参数不保存的 bug)
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    onChangeRef.current?.({
      nodes: nodes.map((n) => ({ id: n.id, tool: n.data.tool, label: n.data.label, input: n.data.input, position: n.position })),
      edges: edges.map((e) => ({ source: e.source, target: e.target })),
    });
  }, [nodes, edges]);

  const onNodesChange = useCallback((cs: NodeChange[]) => setNodes((nds) => applyNodeChanges(cs, nds) as Node<ToolNodeData>[]), []);
  const onEdgesChange = useCallback((cs: EdgeChange[]) => setEdges((es) => applyEdgeChanges(cs, es)), []);
  const onConnect = useCallback((c: Connection) => {
    setEdges((es) => {
      if (c.source === c.target) return es; // 禁止自环
      if (es.some((e) => e.source === c.source && e.target === c.target)) return es; // 去重
      return addEdge({ ...c, animated: true, style: { stroke: 'var(--brand-color)' } }, es);
    });
  }, []);

  const addTool = (entry: ToolEntry) => {
    const id = `n${Date.now().toString(36).slice(-5)}`;
    setNodes((nds) => [
      ...nds,
      {
        id,
        type: 'tool',
        data: {
          tool: entry.code,
          label: entry.label,
          // 把 preset 当作初始 input —— 节点拖进去就有专业 prompt / 默认市场
          input: { ...(entry.preset ?? {}) },
        },
        position: { x: 120 + nds.length * 36, y: 80 + nds.length * 64 },
      },
    ]);
    setSelected(id);
  };

  const updateInput = (nodeId: string, key: string, value: string) => {
    setNodes((nds) => nds.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, input: { ...n.data.input, [key]: value } } } : n)));
  };

  const deleteNode = (nodeId: string) => {
    setNodes((nds) => nds.filter((n) => n.id !== nodeId));
    setEdges((es) => es.filter((e) => e.source !== nodeId && e.target !== nodeId));
    setSelected(null);
  };

  const selectedNode = nodes.find((n) => n.id === selected);

  // 校验:环 + 孤立节点
  const warnings = useMemo(() => {
    const w: string[] = [];
    const ids = nodes.map((n) => n.id);
    if (nodes.length > 1 && hasCycle(ids, edges)) w.push('存在循环依赖,执行会失败');
    if (nodes.length > 1) {
      const connected = new Set<string>();
      edges.forEach((e) => { connected.add(e.source); connected.add(e.target); });
      const orphans = ids.filter((id) => !connected.has(id));
      if (orphans.length) w.push(`${orphans.length} 个孤立节点未连线`);
    }
    return w;
  }, [nodes, edges]);

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden">
      {/* 收起态:左上角唤出按钮 */}
      {!paletteOpen && (
        <button
          onClick={() => setPaletteOpen(true)}
          className="absolute top-3 left-3 z-20 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-cream-50/95 backdrop-blur border border-cream-400 shadow-soft text-xs font-medium text-ink-700 hover:border-claude-300 transition-colors"
        >
          <span className="text-claude-orange">＋</span> 工具库
        </button>
      )}

      {/* Tool palette —— 浮层(n8n / Dify 启发):搜索 + 分类组 + 描述, 可收起 */}
      {paletteOpen && (
      <aside className="material-card absolute left-4 top-4 z-20 flex max-h-[calc(100%-2rem)] w-60 flex-col gap-3 overflow-y-auto rounded-[24px] p-4">
        <div className="flex items-baseline justify-between">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">工具库</div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-ink-400 font-mono">{TOOL_LIBRARY.length} 节点</span>
            <button onClick={() => setPaletteOpen(false)} aria-label="收起工具库" className="text-ink-400 hover:text-ink-700 text-base leading-none -my-1">－</button>
          </div>
        </div>

        {/* 搜索框 */}
        <div className="relative">
          <input
            value={paletteQuery}
            onChange={(e) => setPaletteQuery(e.target.value)}
            placeholder="搜索节点..."
            aria-label="搜索工作流工具"
            className="material-inset h-10 w-full pl-7 pr-3 text-xs border border-transparent rounded-full
                       focus:outline-none focus:border-claude-500 focus:shadow-ringClaude transition-all"
          />
          <svg
            width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden
            className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
        </div>

        {/* 分组渲染:筛选后没结果给提示 */}
        {filteredEntries.length === 0 && (
          <div className="text-[11px] text-ink-400 text-center py-6">没找到匹配的节点</div>
        )}

        {(['ai', 'agent', 'memory'] as const).map((cat) => {
          const items = entriesByCat.get(cat);
          if (!items || items.length === 0) return null;
          const meta = CATEGORY_META[cat];
          const collapsed = collapsedCats.has(cat);
          return (
            <div key={cat}>
              <button
                onClick={() => toggleCat(cat)}
                className="w-full flex items-center justify-between mb-1.5 text-left group"
              >
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium" style={{ color: meta.color }}>
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: meta.color }} />
                  {meta.label}
                  <span className="text-ink-400 font-normal ml-1">({items.length})</span>
                </span>
                <span className={`text-ink-400 text-[10px] transition-transform ${collapsed ? '-rotate-90' : ''}`}>▾</span>
              </button>
              {!collapsed && (
                <div className="space-y-1 pl-0.5">
                  {items.map((e) => (
                    <button
                      key={e.id}
                      onClick={() => addTool(e)}
                      title={e.hint}
                      className={`group/item w-full text-left px-3 py-3 border border-white/70 rounded-2xl ${e.category === 'agent' ? 'tone-lavender' : e.category === 'memory' ? 'tone-butter' : 'tone-mint'}
                                 transition-all duration-150
                                 hover:border-claude-300 hover:bg-cream-50 hover:-translate-y-[1px] hover:shadow-soft
                                 focus-visible:outline-none focus-visible:shadow-ringClaude`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          aria-hidden
                          className="w-1 h-3 rounded-full flex-shrink-0 opacity-60 group-hover/item:opacity-100 transition-opacity"
                          style={{ background: meta.color }}
                        />
                        <div className="text-xs font-medium text-ink-900 leading-tight truncate flex-1">{e.label}</div>
                        <span className="text-ink-300 group-hover/item:text-claude-orange transition-colors text-xs">+</span>
                      </div>
                      <div className="text-[10px] text-ink-500 mt-0.5 leading-snug line-clamp-2">{e.hint}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </aside>
      )}

      {/* Canvas —— 全幅铺满, 工具库/参数浮在其上 */}
      <div className="absolute inset-0">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, n) => setSelected(n.id)}
          onPaneClick={() => setSelected(null)}
          fitView
          fitViewOptions={{ maxZoom: 1, padding: { left: paletteOpen ? '280px' : '32px', right: '32px', top: '64px', bottom: '64px' } }}
          proOptions={{ hideAttribution: true }}
          deleteKeyCode={['Backspace', 'Delete']}
        >
          <Background gap={24} size={1.3} color="var(--canvas-grid)" />
          <Controls showInteractive={false} fitViewOptions={{ maxZoom: 1, padding: { left: paletteOpen ? '280px' : '32px', right: '32px', top: '64px', bottom: '64px' } }} className="!overflow-hidden !rounded-2xl !border !border-white !shadow-card" />
          <MiniMap pannable zoomable maskColor="var(--canvas-mask)" nodeColor="var(--chart-1)" className="!rounded-2xl !border !border-white !shadow-card max-sm:!hidden" />
        </ReactFlow>
        {/* 状态/校验条 —— 顶部居中, 避开左右浮层 */}
        <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 text-[11px] pointer-events-none">
          <span className="px-2 py-1 rounded bg-white/90 border border-cream-300 text-ink-500">
            {nodes.length} 节点 · {edges.length} 连线
          </span>
          {warnings.map((w) => (
            <span key={w} className="px-2 py-1 rounded bg-amber-50 border border-amber-200 text-amber-700">⚠ {w}</span>
          ))}
        </div>
      </div>

      {/* Inspector —— 浮层, 选中节点时出现 */}
      {selectedNode && (
      <aside className="material-card absolute right-4 top-4 z-20 max-h-[calc(100%-2rem)] w-72 overflow-y-auto rounded-[24px] p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="text-[10px] uppercase tracking-wider text-ink-400">参数</div>
          <button onClick={() => setSelected(null)} aria-label="关闭参数面板" className="text-ink-400 hover:text-ink-700 text-sm leading-none">✕</button>
        </div>
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-medium">{selectedNode.data.label}</div>
                <div className="text-[10px] text-ink-400 font-mono">{selectedNode.data.tool}</div>
              </div>
              <button
                onClick={() => deleteNode(selectedNode.id)}
                className="text-[11px] text-red-500 hover:text-red-700 hover:underline flex-shrink-0"
              >
                删除节点
              </button>
            </div>
            <hr className="border-cream-300" />
            <InputEditor node={selectedNode} onChange={(k, v) => updateInput(selectedNode.id, k, v)} />
            <div className="text-[10px] text-ink-400 mt-3 leading-relaxed">
              用 <code className="bg-cream-200 px-1 rounded break-all">{'{{ $.<nodeId>.output.<path> }}'}</code> 引用上游节点输出。
            </div>
          </div>
      </aside>
      )}
    </div>
  );
}

export function WorkflowCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function InputEditor({ node, onChange }: { node: Node<ToolNodeData>; onChange: (k: string, v: string) => void }) {
  const fields = FIELDS_BY_TOOL[node.data.tool] ?? [{ key: 'value' }];
  return (
    <>
      {fields.map(({ key, placeholder }) => {
        const val = (node.data.input as any)[key] ?? '';
        const common = 'material-inset w-full rounded-xl border border-transparent px-3 py-2 text-xs outline-none focus:border-claude-500';
        return (
          <div key={key}>
            <label className="block text-[11px] text-ink-500 mb-1">{key}</label>
            {LONG_FIELDS.has(key) ? (
              <textarea value={val} onChange={(e) => onChange(key, e.target.value)} placeholder={placeholder ?? key} rows={3} className={common + ' resize-y'} />
            ) : (
              <input value={val} onChange={(e) => onChange(key, e.target.value)} placeholder={placeholder ?? key} className={common} />
            )}
          </div>
        );
      })}
    </>
  );
}
