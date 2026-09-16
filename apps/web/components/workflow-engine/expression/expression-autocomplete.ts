/**
 * Expression autocomplete —— 给 expression-editor 提供建议清单.
 *
 * 表达式上下文（与后端 expr 引擎和 resolveTemplate 对齐）:
 *   {{<nodeId>.outputs.<field>}} → 上游节点产出
 *   {{<nodeId>.params.<field>}}  → 上游节点参数（少用）
 *   {{inputs.<field>}}           → 工作流输入
 *   {{vars.<name>}}              → set_vars 节点设的变量
 *   {{run.id}} / {{run.startedAt}} → 当前运行元数据
 *   函数:if(a,b,c) / coalesce / lower / upper / len / contains / now / date / json / round / clamp / split / join / regex_match / replace
 *
 * 这里不做真正的 LSP, 只输出 "可能补全的候选列表 + 简要说明", 由 expression-editor 用浮层显示.
 */

import type { CanvasNode } from '@/lib/workflow-engine/canvas-store';

export interface Suggestion {
  insertText: string;
  display: string;
  kind: 'node' | 'field' | 'fn' | 'special' | 'op' | 'literal';
  detail?: string;
}

/** 表达式里可用的内置函数 —— 与 apps/api/src/modules/workflow-engine/expr 的函数库保持一致 */
export const BUILTIN_FUNCTIONS: Suggestion[] = [
  { insertText: 'if(${cond}, ${a}, ${b})', display: 'if(cond, a, b)', kind: 'fn', detail: '三元条件' },
  { insertText: 'coalesce(${a}, ${b})', display: 'coalesce(a, b, ...)', kind: 'fn', detail: '取首个非空' },
  { insertText: 'lower(${s})', display: 'lower(s)', kind: 'fn', detail: '转小写' },
  { insertText: 'upper(${s})', display: 'upper(s)', kind: 'fn', detail: '转大写' },
  { insertText: 'len(${x})', display: 'len(x)', kind: 'fn', detail: '字符串/数组长度' },
  { insertText: 'contains(${haystack}, ${needle})', display: 'contains(a, b)', kind: 'fn', detail: '字符串/数组包含' },
  { insertText: 'now()', display: 'now()', kind: 'fn', detail: '当前时间(ISO)' },
  { insertText: 'date(${ts})', display: 'date(ts)', kind: 'fn', detail: '解析为日期对象' },
  { insertText: 'json(${x})', display: 'json(x)', kind: 'fn', detail: '序列化为 JSON' },
  { insertText: 'round(${n})', display: 'round(n)', kind: 'fn', detail: '四舍五入' },
  { insertText: 'clamp(${n}, ${min}, ${max})', display: 'clamp(n, min, max)', kind: 'fn', detail: '区间夹取' },
  { insertText: 'split(${s}, ${sep})', display: 'split(s, sep)', kind: 'fn', detail: '字符串分割' },
  { insertText: 'join(${arr}, ${sep})', display: 'join(arr, sep)', kind: 'fn', detail: '数组拼接' },
  { insertText: 'regex_match(${s}, ${re})', display: 'regex_match(s, re)', kind: 'fn', detail: '正则匹配' },
  { insertText: 'replace(${s}, ${from}, ${to})', display: 'replace(s, from, to)', kind: 'fn', detail: '字符串替换' },
];

/** 顶层 scope key —— 候选根 */
export const SCOPE_ROOTS: Suggestion[] = [
  { insertText: 'inputs', display: 'inputs', kind: 'special', detail: '工作流输入字典' },
  { insertText: 'vars', display: 'vars', kind: 'special', detail: 'set_vars 产物' },
  { insertText: 'run', display: 'run', kind: 'special', detail: '运行元数据(id, startedAt)' },
];

const RUN_FIELDS: Suggestion[] = [
  { insertText: 'id', display: 'run.id', kind: 'field' },
  { insertText: 'startedAt', display: 'run.startedAt', kind: 'field' },
  { insertText: 'tenantId', display: 'run.tenantId', kind: 'field' },
];

/** Token —— 把光标前的标识符链拆出来, 决定补全什么 */
interface Token {
  /** 用户光标前的"未完成片段" */
  fragment: string;
  /** 已确定的前缀路径, 不含未完成片段 */
  prefix: string[];
  /** 光标是否在 {{ }} 内 */
  insideTemplate: boolean;
  /** 整段补全替换起点(相对原文本) */
  start: number;
}

/**
 * 解析光标位置上下文, 返回一个 Token —— 决定后续补全:
 *   "{{ag" → fragment="ag", prefix=[], insideTemplate=true
 *   "{{agent_1.out" → fragment="out", prefix=["agent_1"], insideTemplate=true
 *   "len(" → fragment="", prefix=[], insideTemplate=false  (在裸表达式区域)
 */
export function parseCursorToken(text: string, cursor: number, isTemplate: boolean): Token | null {
  // 找到光标前最近一次 {{ 与 }}
  const before = text.slice(0, cursor);
  const tplOpen = before.lastIndexOf('{{');
  const tplClose = before.lastIndexOf('}}');
  const insideTemplate = isTemplate ? tplOpen > tplClose : !isTemplate; // bare 表达式视为 inside
  if (isTemplate && !insideTemplate) return null;

  // 在 inside 区取最后一个标识符链
  const start = isTemplate ? tplOpen + 2 : 0;
  const region = before.slice(start);
  // 反向扫描, 直到不再是 [A-Za-z0-9_.]
  let i = region.length;
  while (i > 0) {
    const ch = region.charCodeAt(i - 1);
    const ok =
      (ch >= 48 && ch <= 57)  // 0-9
      || (ch >= 65 && ch <= 90) // A-Z
      || (ch >= 97 && ch <= 122) // a-z
      || ch === 95 // _
      || ch === 46; // .
    if (!ok) break;
    i--;
  }
  const chain = region.slice(i);
  const parts = chain.split('.');
  const fragment = parts.pop() ?? '';
  const prefix = parts;
  return { fragment, prefix, insideTemplate: true, start: start + i + (chain.length - fragment.length) };
}

/**
 * 主入口 —— 根据光标上下文给出候选.
 *
 *   - prefix=[]              → 节点 id + inputs/vars/run + 函数(裸表达式)
 *   - prefix=[nodeId]        → outputs / params
 *   - prefix=[nodeId, 'outputs'] → 该节点已知 paramsSchema 的字段(尽力)
 *   - prefix=['inputs']      → workflow.inputs 顶层 key
 *   - prefix=['vars']        → set_vars 节点声明的变量名
 *   - prefix=['run']         → id / startedAt / tenantId
 */
export interface AutocompleteInput {
  text: string;
  cursor: number;
  isTemplate: boolean;
  nodes: CanvasNode[];
  /** workflow.inputs schema 顶层 key */
  inputsKeys?: string[];
  /** vars 名字 —— 扫描 set_vars 节点参数自动得到 */
  varsKeys?: string[];
  /** 节点 paramsSchema map(用于 outputs/params 字段提示) */
  schemaByType?: Map<string, Record<string, { type?: string; description?: string }>>;
}

export function computeSuggestions(input: AutocompleteInput): { token: Token | null; suggestions: Suggestion[] } {
  const token = parseCursorToken(input.text, input.cursor, input.isTemplate);
  if (!token) return { token: null, suggestions: [] };
  const { prefix, fragment } = token;

  let pool: Suggestion[] = [];

  if (prefix.length === 0) {
    // 节点 id + scope root + 函数
    pool = [
      ...input.nodes
        .filter((n) => n.type !== 'sticky')
        .map<Suggestion>((n) => ({
          insertText: n.id,
          display: n.id,
          kind: 'node',
          detail: n.label || n.type,
        })),
      ...SCOPE_ROOTS,
      ...BUILTIN_FUNCTIONS,
    ];
  } else if (prefix.length === 1) {
    const head = prefix[0];
    if (head === 'inputs') {
      pool = (input.inputsKeys ?? []).map((k) => ({ insertText: k, display: `inputs.${k}`, kind: 'field' }));
    } else if (head === 'vars') {
      pool = (input.varsKeys ?? []).map((k) => ({ insertText: k, display: `vars.${k}`, kind: 'field' }));
    } else if (head === 'run') {
      pool = RUN_FIELDS;
    } else {
      // node.x
      const node = input.nodes.find((n) => n.id === head);
      if (node) {
        pool = [
          { insertText: 'outputs', display: `${head}.outputs`, kind: 'field', detail: '节点产出' },
          { insertText: 'params', display: `${head}.params`, kind: 'field', detail: '节点入参' },
          { insertText: 'status', display: `${head}.status`, kind: 'field', detail: '运行状态' },
        ];
      }
    }
  } else if (prefix.length === 2) {
    const [head, mid] = prefix;
    const node = input.nodes.find((n) => n.id === head);
    if (node && (mid === 'outputs' || mid === 'params')) {
      const schema = input.schemaByType?.get(node.type);
      if (schema) {
        pool = Object.entries(schema).map(([k, spec]) => ({
          insertText: k,
          display: `${head}.${mid}.${k}`,
          kind: 'field',
          detail: spec.description || spec.type,
        }));
      }
      // 始终带几个通用输出
      if (mid === 'outputs') {
        pool.push(
          { insertText: 'text', display: `${head}.outputs.text`, kind: 'field', detail: '通用文本输出' },
          { insertText: 'answer', display: `${head}.outputs.answer`, kind: 'field', detail: 'agent_loop 等的答案' },
          { insertText: 'result', display: `${head}.outputs.result`, kind: 'field', detail: '通用结果' },
        );
      }
    }
  }

  const f = fragment.toLowerCase();
  const matched = pool
    .filter((s) => s.insertText.toLowerCase().includes(f) || s.display.toLowerCase().includes(f))
    .sort((a, b) => {
      // 前缀匹配优先
      const ap = a.insertText.toLowerCase().startsWith(f) ? 0 : 1;
      const bp = b.insertText.toLowerCase().startsWith(f) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return a.insertText.localeCompare(b.insertText);
    })
    .slice(0, 12);

  return { token, suggestions: matched };
}

/** 从已有节点参数里扫出 set_vars 声明的变量名(尽力) */
export function extractVarsKeys(nodes: CanvasNode[]): string[] {
  const out = new Set<string>();
  for (const n of nodes) {
    if (n.type !== 'set_vars') continue;
    const vars = n.params?.vars;
    if (vars && typeof vars === 'object' && !Array.isArray(vars)) {
      Object.keys(vars).forEach((k) => out.add(k));
    }
    const single = n.params?.name;
    if (typeof single === 'string' && single) out.add(single);
  }
  return Array.from(out).sort();
}
