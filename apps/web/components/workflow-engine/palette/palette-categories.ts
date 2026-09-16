/**
 * Palette categories (v2) —— 在 lib/workflow-engine-meta 的 6 大类基础上,
 * 扩出 v2 增量节点（call_workflow / try_catch / throw / wait_event / human_approval / sticky）
 * 的分类与图标元数据.
 *
 * 这里只关心展示, 不要在这里写参数 schema —— schema 由后端 /workflow-engine/actions 推送.
 */

import {
  CATEGORIES as BASE_CATEGORIES,
  TYPE_CATEGORY as BASE_TYPE_CATEGORY,
  TYPE_LABEL as BASE_TYPE_LABEL,
  type NodeCategory,
} from '@/lib/workflow-engine-meta';

export type PaletteCategory = NodeCategory;
export const CATEGORY_ORDER: PaletteCategory[] = [
  'agentic', 'llm', 'control', 'data', 'tools', 'io',
];

export const PALETTE_CATEGORIES = BASE_CATEGORIES;

/** 给每个类别一个 SVG-free 字符标签( emoji 在 ink-ish UI 里有点跳, 用 mono 标签 ) */
export const CATEGORY_GLYPH: Record<PaletteCategory, string> = {
  agentic: '◎',
  llm: '✺',
  control: '⌬',
  data: '∑',
  tools: '⚒',
  io: '⤓',
};

/** v2 新增节点类型 → 类别 */
const V2_TYPE_CATEGORY: Record<string, PaletteCategory> = {
  // 子流程组合 / 错误处理 / 等待信号 / 人工审批 —— 都是控制流
  call_workflow: 'control',
  try_catch: 'control',
  throw: 'control',
  wait_event: 'control',
  human_approval: 'control',
};

const V2_TYPE_LABEL: Record<string, string> = {
  call_workflow: '调用子流程',
  try_catch: 'Try/Catch',
  throw: '抛出错误',
  wait_event: '等待事件',
  human_approval: '人工审批',
  sticky: '便签',
};

/** sticky 是一个画布伪类型 —— 不进入后端 catalog, 但调色板里要显示 */
export const STICKY_TYPE = 'sticky';

export function paletteCategoryOf(type: string): PaletteCategory {
  return (V2_TYPE_CATEGORY[type] as PaletteCategory | undefined)
    ?? (BASE_TYPE_CATEGORY[type] as PaletteCategory | undefined)
    ?? 'tools';
}

export function paletteLabelOf(type: string): string {
  return V2_TYPE_LABEL[type] ?? BASE_TYPE_LABEL[type] ?? type;
}

export function paletteColorOf(type: string): string {
  return PALETTE_CATEGORIES[paletteCategoryOf(type)].color;
}

/** 调色板搜索匹配:在 type / 标签 / 描述 / 类别名 / 同义词上 case-insensitive 包含匹配 */
const SYNONYMS: Record<string, string[]> = {
  http_request: ['api', '调用', 'fetch', 'rest', 'url'],
  llm_generate: ['写', '生成', '文案', 'gpt', 'claude'],
  agent_loop: ['agent', 'react', '智能体', '工具'],
  plan: ['规划', '分解', '步骤', 'steps'],
  branch: ['if', '判断', '条件'],
  switch: ['case', '分支', '匹配'],
  parallel_map: ['并行', 'fanout', 'fan-out'],
  loop_until: ['循环', '重试', 'retry'],
  call_workflow: ['子流程', 'invoke', 'sub'],
  try_catch: ['错误', '捕获', '异常', '兜底'],
  wait_event: ['等待', 'webhook', 'callback'],
  human_approval: ['审批', '审核', '人工'],
  email_send: ['email', '邮件', 'mail', '通知'],
  webhook_emit: ['通知', '事件', 'emit'],
  knowledge_search: ['rag', '检索', '搜索', '知识库'],
  amazon_sync_inventory: ['库存', 'stock', '亚马逊'],
};

export function matchesQuery(type: string, label: string, description: string | undefined, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (type.toLowerCase().includes(q)) return true;
  if (label.toLowerCase().includes(q)) return true;
  if ((description ?? '').toLowerCase().includes(q)) return true;
  const syn = SYNONYMS[type];
  if (syn && syn.some((s) => s.toLowerCase().includes(q))) return true;
  return false;
}
