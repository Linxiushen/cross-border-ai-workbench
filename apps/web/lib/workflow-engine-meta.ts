/**
 * Workflow-engine 节点的前端元数据 —— 分类、配色、图标、分组。
 *
 * 后端 `/workflow-engine/actions` 返回每个节点的 {type, description, paramsSchema};
 * 这里补充前端展示需要的语义分类与配色,并把扁平的 action 列表按分类分组成调色板。
 *
 * 单一事实来源:节点 → 分类 的映射只在这里维护。新增节点类型时在 TYPE_CATEGORY 里加一行即可。
 */

export type NodeCategory = 'io' | 'agentic' | 'llm' | 'data' | 'control' | 'tools';

export interface CategoryMeta {
  key: NodeCategory;
  label: string;
  /** 主色(节点边框/文字) */
  color: string;
  /** 简述 */
  hint: string;
}

export const CATEGORIES: Record<NodeCategory, CategoryMeta> = {
  io: { key: 'io', label: '输入 / 输出', color: '#64748b', hint: '起点、占位与空操作' },
  agentic: { key: 'agentic', label: '智能体', color: '#7c3aed', hint: '自主推理、规划、路由、反思' },
  llm: { key: 'llm', label: 'LLM 能力', color: '#0891b2', hint: '分类 / 抽取 / 打分 / 生成 / 摘要' },
  data: { key: 'data', label: '数据处理', color: '#0d9488', hint: '表达式驱动的整形、过滤、聚合' },
  control: { key: 'control', label: '流程控制', color: '#d97706', hint: '分支、循环、并行、等待' },
  tools: { key: 'tools', label: '工具 / 集成', color: '#2563eb', hint: 'MCP 工具与外部系统' },
};

/** 节点类型 → 分类。覆盖后端注册的 27 个 action + executor 特殊类型。 */
export const TYPE_CATEGORY: Record<string, NodeCategory> = {
  // io
  manual_input: 'io',
  noop: 'io',
  // agentic 核心
  agent_loop: 'agentic',
  plan: 'agentic',
  llm_route: 'agentic',
  reflect: 'agentic',
  critic: 'agentic',
  // llm
  llm_classify: 'llm',
  llm_extract: 'llm',
  llm_score: 'llm',
  llm_generate: 'llm',
  summarize: 'llm',
  // data
  switch: 'data',
  filter: 'data',
  map_expr: 'data',
  aggregate: 'data',
  set_vars: 'data',
  template: 'data',
  assert: 'data',
  transform: 'data',
  // control
  branch: 'control',
  parallel_map: 'control',
  loop_until: 'control',
  sleep: 'control',
  // tools / 集成
  http_request: 'tools',
  image_generate: 'tools',
  listing_generate: 'tools',
  knowledge_search: 'tools',
  memory_save: 'tools',
  email_send: 'tools',
  webhook_emit: 'tools',
  agent_converse: 'tools',
  amazon_sync_orders: 'tools',
  amazon_sync_inventory: 'tools',
  amazon_pull_report: 'tools',
};

/** 中文显示名(后端 description 偏长,这里给短标签用于节点/调色板) */
export const TYPE_LABEL: Record<string, string> = {
  manual_input: '手动输入', noop: '空操作',
  agent_loop: 'Agent 循环', plan: '任务规划', llm_route: '语义路由', reflect: '自我反思', critic: '内容审查',
  llm_classify: 'LLM 分类', llm_extract: 'LLM 抽取', llm_score: 'LLM 打分', llm_generate: 'LLM 生成', summarize: '摘要',
  switch: '多路分支', filter: '过滤', map_expr: '映射', aggregate: '聚合', set_vars: '设变量', template: '模板', assert: '断言', transform: '转换',
  branch: '条件分支', parallel_map: '并行映射', loop_until: '循环直到', sleep: '等待',
  http_request: 'HTTP 请求', image_generate: 'AI 出图', listing_generate: 'Listing 生成', knowledge_search: '知识检索',
  memory_save: '保存记忆', email_send: '发邮件', webhook_emit: 'Webhook', agent_converse: 'Agent 对话',
  amazon_sync_orders: '同步订单', amazon_sync_inventory: '同步库存', amazon_pull_report: '拉取报表',
};

export function categoryOf(type: string): NodeCategory {
  return TYPE_CATEGORY[type] ?? 'tools';
}

export function colorOf(type: string): string {
  return CATEGORIES[categoryOf(type)].color;
}

export function labelOf(type: string): string {
  return TYPE_LABEL[type] ?? type;
}

export interface CatalogAction {
  type: string;
  description: string;
  paramsSchema: Record<string, { type?: string; required?: boolean; description?: string }>;
  avgDurationSec?: number;
}

export interface PaletteGroup {
  category: CategoryMeta;
  actions: CatalogAction[];
}

/** 按分类把 action 列表分组,分类按既定顺序;agentic 排在最前以突出"智能"能力 */
const CATEGORY_ORDER: NodeCategory[] = ['agentic', 'llm', 'data', 'control', 'tools', 'io'];

export function groupActions(actions: CatalogAction[]): PaletteGroup[] {
  const byCat = new Map<NodeCategory, CatalogAction[]>();
  for (const a of actions) {
    const cat = categoryOf(a.type);
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push(a);
  }
  const groups: PaletteGroup[] = [];
  for (const key of CATEGORY_ORDER) {
    const list = byCat.get(key);
    if (list && list.length) groups.push({ category: CATEGORIES[key], actions: list.sort((a, b) => a.type.localeCompare(b.type)) });
  }
  return groups;
}

/** run step 状态 → 配色(节点高亮 + 徽章) */
export const STEP_STATUS: Record<string, { ring: string; badge: string; label: string }> = {
  running: { ring: '#2563eb', badge: 'bg-blue-100 text-blue-700 animate-pulse', label: '运行中' },
  succeeded: { ring: '#059669', badge: 'bg-emerald-100 text-emerald-700', label: '成功' },
  failed: { ring: '#dc2626', badge: 'bg-red-100 text-red-700', label: '失败' },
  retrying: { ring: '#d97706', badge: 'bg-amber-100 text-amber-700', label: '重试中' },
  skipped: { ring: '#94a3b8', badge: 'bg-ink-100 text-ink-400', label: '跳过' },
  pending: { ring: '#cbd5e1', badge: 'bg-cream-100 text-ink-500', label: '待执行' },
};
