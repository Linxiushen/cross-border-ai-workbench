import { Expr, ExprError } from './ast';
import { FUNCTIONS, hasFunction } from './functions';

/**
 * Evaluator —— 求值 AST。安全沙箱:
 *   - 标识符只在传入的 scope 里查（找不到 → undefined）
 *   - 成员/下标访问屏蔽 __proto__ / constructor / prototype（防原型链逃逸）
 *   - 函数只能调用 FUNCTIONS 白名单里的（无法拿到任意 JS 函数）
 *   - 无 eval、无 IO、无副作用
 */

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface EvalScope {
  [key: string]: any;
}

export function evaluate(node: Expr, scope: EvalScope): any {
  switch (node.kind) {
    case 'number': return node.value;
    case 'string': return node.value;
    case 'bool': return node.value;
    case 'null': return null;

    case 'ident':
      // 也允许把无参函数名当 ident 引用（极少用），否则查 scope
      return Object.prototype.hasOwnProperty.call(scope, node.name) ? scope[node.name] : undefined;

    case 'array':
      return node.items.map((it) => evaluate(it, scope));

    case 'object': {
      const obj: Record<string, any> = {};
      for (const { key, value } of node.props) {
        if (BLOCKED_KEYS.has(key)) continue;
        obj[key] = evaluate(value, scope);
      }
      return obj;
    }

    case 'member': {
      const obj = evaluate(node.object, scope);
      return safeAccess(obj, node.property);
    }

    case 'index': {
      const obj = evaluate(node.object, scope);
      const idx = evaluate(node.index, scope);
      return safeAccess(obj, idx);
    }

    case 'unary': {
      const v = evaluate(node.operand, scope);
      if (node.op === '!') return !truthy(v);
      if (node.op === '-') return -toNumber(v);
      return +toNumber(v);
    }

    case 'logical': {
      const left = evaluate(node.left, scope);
      if (node.op === '&&') return truthy(left) ? evaluate(node.right, scope) : left;
      if (node.op === '||') return truthy(left) ? left : evaluate(node.right, scope);
      // ?? nullish
      return left == null ? evaluate(node.right, scope) : left;
    }

    case 'conditional':
      return truthy(evaluate(node.test, scope)) ? evaluate(node.consequent, scope) : evaluate(node.alternate, scope);

    case 'binary':
      return evalBinary(node.op, evaluate(node.left, scope), evaluate(node.right, scope));

    case 'call': {
      if (node.callee.kind !== 'ident' || !hasFunction(node.callee.name)) {
        const name = node.callee.kind === 'ident' ? node.callee.name : '<expr>';
        throw new ExprError(`unknown function '${name}'`);
      }
      const args = node.args.map((a) => evaluate(a, scope));
      return FUNCTIONS[node.callee.name](...args);
    }
  }
}

function safeAccess(obj: any, key: any): any {
  if (obj == null) return undefined;
  const k = typeof key === 'number' ? key : String(key);
  if (typeof k === 'string' && BLOCKED_KEYS.has(k)) return undefined;
  // 只允许 string/number 下标；其它（如对象）非法
  const v = obj[k as any];
  return typeof v === 'function' ? undefined : v; // 不暴露方法引用
}

function evalBinary(op: string, l: any, r: any): any {
  switch (op) {
    case '+':
      // 任一为字符串 → 拼接；否则数值加
      if (typeof l === 'string' || typeof r === 'string') return strify(l) + strify(r);
      return toNumber(l) + toNumber(r);
    case '-': return toNumber(l) - toNumber(r);
    case '*': return toNumber(l) * toNumber(r);
    case '/': { const d = toNumber(r); return d === 0 ? 0 : toNumber(l) / d; }
    case '%': { const d = toNumber(r); return d === 0 ? 0 : toNumber(l) % d; }
    case '==': return looseEq(l, r);
    case '!=': return !looseEq(l, r);
    case '<': return cmp(l, r) < 0;
    case '<=': return cmp(l, r) <= 0;
    case '>': return cmp(l, r) > 0;
    case '>=': return cmp(l, r) >= 0;
    case 'in':
      if (Array.isArray(r)) return r.includes(l);
      if (r && typeof r === 'object') return String(l) in r;
      if (typeof r === 'string') return r.includes(strify(l));
      return false;
  }
  throw new ExprError(`unknown operator '${op}'`);
}

function truthy(v: any): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') return Object.keys(v).length > 0;
  return Boolean(v);
}
function toNumber(v: any): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
}
function strify(v: any): string {
  if (v == null) return '';
  return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
}
function looseEq(l: any, r: any): boolean {
  if (l == null && r == null) return true;
  if (typeof l === 'number' || typeof r === 'number') return toNumber(l) === toNumber(r);
  return strify(l) === strify(r);
}
function cmp(l: any, r: any): number {
  if (typeof l === 'number' || typeof r === 'number') {
    const a = toNumber(l), b = toNumber(r);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const a = strify(l), b = strify(r);
  return a < b ? -1 : a > b ? 1 : 0;
}
