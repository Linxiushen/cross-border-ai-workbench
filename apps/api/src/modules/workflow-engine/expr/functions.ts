/**
 * 表达式语言内置函数库 —— 全部纯函数、无 IO、无 eval。
 * agentic 工作流用它们做路由判定、数据整形、文本处理等。
 *
 * 调用形式: fnName(arg1, arg2, ...)，参数已被求值为 JS 值。
 */

export type ExprFn = (...args: any[]) => any;

function toNum(v: any): number {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
}
function toStr(v: any): string {
  if (v == null) return '';
  return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
}
function toArr(v: any): any[] {
  return Array.isArray(v) ? v : v == null ? [] : [v];
}

export const FUNCTIONS: Record<string, ExprFn> = {
  // ─── 通用 / 类型 ───
  len: (v) => (v == null ? 0 : Array.isArray(v) || typeof v === 'string' ? v.length : typeof v === 'object' ? Object.keys(v).length : 0),
  coalesce: (...args) => args.find((a) => a != null) ?? null,
  default: (v, d) => (v == null || v === '' ? d : v),
  type: (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v),
  isEmpty: (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && Object.keys(v).length === 0),
  isNil: (v) => v == null,
  bool: (v) => Boolean(v),
  num: (v) => toNum(v),
  str: (v) => toStr(v),
  ifNull: (v, d) => (v == null ? d : v),

  // ─── 字符串 ───
  upper: (s) => toStr(s).toUpperCase(),
  lower: (s) => toStr(s).toLowerCase(),
  trim: (s) => toStr(s).trim(),
  contains: (s, sub) => (Array.isArray(s) ? s.includes(sub) : toStr(s).includes(toStr(sub))),
  startsWith: (s, p) => toStr(s).startsWith(toStr(p)),
  endsWith: (s, p) => toStr(s).endsWith(toStr(p)),
  replace: (s, a, b) => toStr(s).split(toStr(a)).join(toStr(b)),
  split: (s, sep) => toStr(s).split(toStr(sep)),
  slice: (v, a, b) => (typeof v === 'string' ? v.slice(a, b) : Array.isArray(v) ? v.slice(a, b) : v),
  substr: (s, a, b) => toStr(s).slice(a, b),
  padStart: (s, n, ch) => toStr(s).padStart(toNum(n), toStr(ch ?? ' ')),
  matches: (s, re) => {
    try { return new RegExp(toStr(re)).test(toStr(s)); } catch { return false; }
  },
  capitalize: (s) => { const t = toStr(s); return t.charAt(0).toUpperCase() + t.slice(1); },
  truncate: (s, n) => { const t = toStr(s); return t.length > n ? t.slice(0, toNum(n)) + '…' : t; },

  // ─── 数学 ───
  abs: (n) => Math.abs(toNum(n)),
  round: (n, d) => { const f = Math.pow(10, toNum(d ?? 0)); return Math.round(toNum(n) * f) / f; },
  floor: (n) => Math.floor(toNum(n)),
  ceil: (n) => Math.ceil(toNum(n)),
  min: (...a) => Math.min(...a.flat().map(toNum)),
  max: (...a) => Math.max(...a.flat().map(toNum)),
  clamp: (n, lo, hi) => Math.max(toNum(lo), Math.min(toNum(hi), toNum(n))),
  pow: (a, b) => Math.pow(toNum(a), toNum(b)),
  mod: (a, b) => toNum(a) % toNum(b),

  // ─── 数组 ───
  first: (a) => toArr(a)[0] ?? null,
  last: (a) => { const arr = toArr(a); return arr[arr.length - 1] ?? null; },
  sum: (a) => toArr(a).reduce((s, x) => s + toNum(x), 0),
  avg: (a) => { const arr = toArr(a); return arr.length ? arr.reduce((s, x) => s + toNum(x), 0) / arr.length : 0; },
  count: (v) => (Array.isArray(v) ? v.length : v == null ? 0 : 1),
  join: (a, sep) => toArr(a).map(toStr).join(toStr(sep ?? ',')),
  unique: (a) => Array.from(new Set(toArr(a))),
  reverse: (a) => (typeof a === 'string' ? a.split('').reverse().join('') : [...toArr(a)].reverse()),
  sort: (a) => [...toArr(a)].sort((x, y) => (x > y ? 1 : x < y ? -1 : 0)),
  flatten: (a) => toArr(a).flat(),
  includes: (a, v) => toArr(a).includes(v),
  range: (start, end) => { const r: number[] = []; for (let i = toNum(start); i < toNum(end); i++) r.push(i); return r; },
  pluck: (a, key) => toArr(a).map((x) => (x && typeof x === 'object' ? x[key] : undefined)),
  at: (a, i) => toArr(a)[toNum(i)] ?? null,

  // ─── 对象 ───
  keys: (o) => (o && typeof o === 'object' ? Object.keys(o) : []),
  values: (o) => (o && typeof o === 'object' ? Object.values(o) : []),
  get: (o, path, dflt) => {
    let cur = o;
    for (const seg of toStr(path).split('.')) { if (cur == null) return dflt ?? null; cur = cur[seg]; }
    return cur ?? dflt ?? null;
  },
  has: (o, key) => o != null && typeof o === 'object' && key in o,
  merge: (...objs) => Object.assign({}, ...objs.filter((o) => o && typeof o === 'object')),

  // ─── JSON ───
  jsonParse: (s) => { try { return JSON.parse(toStr(s)); } catch { return null; } },
  jsonStringify: (v) => JSON.stringify(v),

  // ─── 日期 ───
  now: () => Date.now(),
  nowIso: () => new Date().toISOString(),
  formatDate: (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10); },
};

export function hasFunction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(FUNCTIONS, name);
}
