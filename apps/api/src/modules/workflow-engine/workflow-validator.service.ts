import { Injectable } from '@nestjs/common';
import { WorkflowDefinition, WorkflowNodeType } from './types';
import { ActionRegistryService } from './action-registry.service';
import { validateExpression, analyzeExpression, extractTemplateExprs } from './expr';

/**
 * WorkflowValidatorService —— 工作流静态校验(执行前)。
 *
 * 在保存 / 运行前抓出问题,而不是跑到一半才炸:
 *   error(阻断):空图、重复 id、悬空边、自环、有向环、未实现的节点类型、缺必填参数、表达式语法错误。
 *   warning(提示):孤立节点、不可达节点、引用了不存在的上游、未知函数。
 *
 * 表达式校验复用安全表达式引擎的 parser + analyzer。
 */

// 由 executor 直接处理、不在 registry 注册的特殊类型
const EXECUTOR_SPECIAL: WorkflowNodeType[] = ['manual_input', 'noop', 'parallel_map', 'loop_until'];
// 这些节点的"裸表达式"参数(非 {{}} 包裹)也要校验
const EXPR_PARAMS: Partial<Record<string, string[]>> = {
  branch: ['expr'],
  switch: ['expr'],
  filter: ['predicate'],
  map_expr: ['expr'],
  assert: ['condition'],
};

export interface ValidationIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  nodeId?: string;
  edge?: { from: string; to: string };
}
export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

@Injectable()
export class WorkflowValidatorService {
  constructor(private readonly registry: ActionRegistryService) {}

  validate(def: WorkflowDefinition): ValidationResult {
    const issues: ValidationIssue[] = [];
    const err = (code: string, message: string, extra: Partial<ValidationIssue> = {}) => issues.push({ level: 'error', code, message, ...extra });
    const warn = (code: string, message: string, extra: Partial<ValidationIssue> = {}) => issues.push({ level: 'warning', code, message, ...extra });

    const nodes = def?.nodes ?? [];
    const edges = def?.edges ?? [];

    if (def?.modelConnection !== undefined) {
      const route = def.modelConnection;
      if (!route || typeof route.connectionId !== 'string' || !route.connectionId.trim() || route.connectionId.length > 200 ||
        (route.modelId !== undefined && (typeof route.modelId !== 'string' || !route.modelId.trim() || route.modelId.length > 200))) {
        err('model_connection', '工作流默认模型连接无效');
      }
    }

    if (nodes.length === 0) {
      err('empty', '工作流至少需要一个节点');
      return finalize(issues);
    }

    // ── id 唯一性 ──
    const ids = new Set<string>();
    const dup = new Set<string>();
    for (const n of nodes) {
      if (ids.has(n.id)) dup.add(n.id);
      ids.add(n.id);
    }
    for (const d of dup) err('dup_id', `节点 id 重复: ${d}`, { nodeId: d });

    const knownTypes = new Set<string>([...this.registry.list().map((a) => a.type), ...EXECUTOR_SPECIAL]);
    const schemaByType = new Map(this.registry.list().map((a) => [a.type, a.paramsSchema]));

    // ── 节点校验 ──
    for (const n of nodes) {
      if (!knownTypes.has(n.type)) {
        err('unknown_type', `节点 ${n.id} 的类型 '${n.type}' 未实现`, { nodeId: n.id });
        continue;
      }
      // 必填参数
      const schema = schemaByType.get(n.type);
      if (schema) {
        for (const [key, spec] of Object.entries(schema)) {
          if (spec.required && (n.params?.[key] == null || n.params[key] === '')) {
            err('missing_param', `节点 ${n.id}(${n.type}) 缺少必填参数 '${key}'`, { nodeId: n.id });
          }
        }
      }
      // {{ }} 模板表达式语法
      for (const [key, val] of Object.entries(n.params ?? {})) {
        if (typeof val !== 'string') continue;
        for (const ex of extractTemplateExprs(val)) {
          const v = validateExpression(ex);
          if (!v.ok) err('bad_template', `节点 ${n.id} 参数 '${key}' 模板表达式非法: ${v.error}`, { nodeId: n.id });
          else this.checkRefs(ex, ids, n.id, warn);
        }
      }
      // 裸表达式参数
      for (const key of EXPR_PARAMS[n.type] ?? []) {
        const raw = n.params?.[key];
        if (typeof raw === 'string' && raw.trim()) {
          const normalized = raw.replace(/\{\{([^}]+)\}\}/g, '($1)');
          const v = validateExpression(normalized);
          if (!v.ok) err('bad_expr', `节点 ${n.id} 的 ${key} 表达式非法: ${v.error}`, { nodeId: n.id });
          else this.checkRefs(normalized, ids, n.id, warn);
        }
      }
    }

    // ── 边校验 ──
    for (const e of edges) {
      if (!ids.has(e.from)) err('dangling_edge', `边引用了不存在的源节点 '${e.from}'`, { edge: e });
      if (!ids.has(e.to)) err('dangling_edge', `边引用了不存在的目标节点 '${e.to}'`, { edge: e });
      if (e.from === e.to) err('self_loop', `节点 ${e.from} 不能连到自己`, { edge: e, nodeId: e.from });
      if (e.when && e.when.trim()) {
        const normalized = e.when.replace(/\{\{([^}]+)\}\}/g, '($1)');
        const v = validateExpression(normalized);
        if (!v.ok) err('bad_when', `边 ${e.from}→${e.to} 的 when 表达式非法: ${v.error}`, { edge: e });
      }
    }

    // ── 环检测 ──
    if (issues.every((i) => i.code !== 'dangling_edge')) {
      if (this.hasCycle(nodes.map((n) => n.id), edges)) {
        err('cycle', '工作流存在循环依赖(必须是有向无环图)');
      }
    }

    // ── 孤立/不可达(warning) ──
    if (nodes.length > 1) {
      const connected = new Set<string>();
      edges.forEach((e) => { connected.add(e.from); connected.add(e.to); });
      for (const n of nodes) if (!connected.has(n.id)) warn('orphan', `节点 ${n.id} 未与任何节点连线`, { nodeId: n.id });

      // 不可达:从所有"根"(无入边)出发 BFS,触达不到的节点
      const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
      edges.forEach((e) => { if (indeg.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1); });
      const roots = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
      const reached = new Set<string>(roots);
      const queue = [...roots];
      const adj = new Map<string, string[]>();
      edges.forEach((e) => { if (!adj.has(e.from)) adj.set(e.from, []); adj.get(e.from)!.push(e.to); });
      while (queue.length) {
        const u = queue.shift()!;
        for (const v of adj.get(u) ?? []) if (!reached.has(v)) { reached.add(v); queue.push(v); }
      }
      for (const n of nodes) if (connected.has(n.id) && !reached.has(n.id)) warn('unreachable', `节点 ${n.id} 不可达(无路径从起点到达)`, { nodeId: n.id });
    }

    return finalize(issues);
  }

  private checkRefs(expr: string, ids: Set<string>, nodeId: string, warn: (c: string, m: string, e?: Partial<ValidationIssue>) => void) {
    const a = analyzeExpression(expr);
    for (const ref of a.refs) {
      if (ref === 'inputs' || ref === '$' || ref === 'item' || ref === 'index') continue;
      if (!ids.has(ref)) warn('unknown_ref', `节点 ${nodeId} 引用了不存在的上游 '${ref}'`, { nodeId });
    }
    for (const fn of a.unknownFns) warn('unknown_fn', `节点 ${nodeId} 调用了未知函数 '${fn}()'`, { nodeId });
  }

  private hasCycle(nodeIds: string[], edges: Array<{ from: string; to: string }>): boolean {
    const adj = new Map<string, string[]>();
    nodeIds.forEach((id) => adj.set(id, []));
    edges.forEach((e) => adj.get(e.from)?.push(e.to));
    const state = new Map<string, number>();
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
}

function finalize(issues: ValidationIssue[]): ValidationResult {
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  return { ok: errors.length === 0, errors, warnings };
}
