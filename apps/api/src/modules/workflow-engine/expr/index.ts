import { Expr, ExprError } from './ast';
import { parse } from './parser';
import { evaluate, EvalScope } from './evaluator';

export { ExprError } from './ast';
export type { EvalScope } from './evaluator';
export { FUNCTIONS } from './functions';
export { analyzeExpression, extractTemplateExprs } from './analyze';
export type { ExprAnalysis } from './analyze';

// 解析缓存:同一表达式只 parse 一次（模板通常复用）
const astCache = new Map<string, Expr>();
function parseCached(src: string): Expr {
  let ast = astCache.get(src);
  if (!ast) {
    ast = parse(src);
    if (astCache.size > 1000) astCache.clear();
    astCache.set(src, ast);
  }
  return ast;
}

/** 求值单个表达式字符串，返回原始值（可能是任意类型） */
export function evaluateExpression(src: string, scope: EvalScope): any {
  return evaluate(parseCached(src), scope);
}

/** 求值为布尔（用于 edge.when / branch / filter）。出错或空 → 默认 true（保持原有 fail-open 语义） */
export function evalBoolean(src: string | undefined, scope: EvalScope, onErrorDefault = true): boolean {
  if (src == null || src.trim() === '') return true;
  try {
    const v = evaluateExpression(src, scope);
    if (Array.isArray(v)) return v.length > 0;
    if (v && typeof v === 'object') return Object.keys(v).length > 0;
    return Boolean(v);
  } catch {
    return onErrorDefault;
  }
}

const INTERP_RE = /\{\{([^}]+)\}\}/g;
const WHOLE_RE = /^\s*\{\{([^}]+)\}\}\s*$/;

/**
 * 模板插值。
 *   - 整串就是一个 {{ expr }} → 返回原始求值结果（保留类型：数字/对象/数组）
 *   - 含其它文本 → 每个 {{ }} 求值后字符串化拼接
 * 出错的片段保留原样（不抛，避免一处写错炸整个 run）。
 */
export function interpolate(template: string, scope: EvalScope): any {
  const whole = template.match(WHOLE_RE);
  if (whole) {
    try {
      return evaluateExpression(whole[1], scope);
    } catch {
      return template;
    }
  }
  return template.replace(INTERP_RE, (full, expr) => {
    try {
      const v = evaluateExpression(expr, scope);
      return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    } catch {
      return full;
    }
  });
}

/** 递归处理任意结构（string / array / object）里的模板 */
export function interpolateDeep(value: any, scope: EvalScope): any {
  if (typeof value === 'string') return interpolate(value, scope);
  if (Array.isArray(value)) return value.map((v) => interpolateDeep(v, scope));
  if (value && typeof value === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolateDeep(v, scope);
    return out;
  }
  return value;
}

/**
 * 由 workflow 执行上下文构建表达式 scope。
 * 暴露: 各上游节点（按 nodeId）、inputs、以及聚合根 `$`。
 * 这样 `step1.outputs.x`、`inputs.y`、`$.step1.outputs.x` 都能用。
 */
export function buildScope(parts: { upstream?: Record<string, any>; runInputs?: Record<string, any>; extra?: Record<string, any> }): EvalScope {
  const upstream = parts.upstream ?? {};
  const inputs = parts.runInputs ?? {};
  const root: EvalScope = { ...upstream, inputs, ...(parts.extra ?? {}) };
  root.$ = root;
  return root;
}

/** 静态校验:能否成功 parse（用于 UI 实时校验表达式合法性） */
export function validateExpression(src: string): { ok: boolean; error?: string } {
  try {
    parse(src);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof ExprError ? e.message : String(e) };
  }
}
