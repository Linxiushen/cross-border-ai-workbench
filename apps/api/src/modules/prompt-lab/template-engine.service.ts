import { Injectable, Logger } from '@nestjs/common';

/**
 * TemplateEngineService —— 零依赖的 prompt 模板引擎（Handlebars 子集）
 *
 * 为什么不直接用 Handlebars/Mustache:
 *   - prompt 渲染是热路径 + 安全敏感（用户数据插值进 system prompt）。引入完整模板库
 *     会带来沙箱逃逸面（helper、原型链、`{{{unescaped}}}`）。这里只实现我们需要的、
 *     行为可审计的子集，并且默认对插值做"prompt 注入软转义"。
 *   - 确定性、可单测、可在 mock 模式下离线跑。
 *
 * 支持语法:
 *   {{var}}                插值（点路径 a.b.c；缺失变量按 strict 模式决定 throw / 空串）
 *   {{#if cond}}..{{/if}}  条件（truthy 判定：非空串/非0/非空数组/非 false/非 null）
 *   {{#unless cond}}..{{/unless}}
 *   {{#each list}}..{{/each}}  遍历，块内可用 {{this}} {{@index}} {{@first}} {{@last}}
 *   {{> partialName}}      局部模板（从 partials map 取，递归渲染）
 *   {{! comment }}         注释（渲染时丢弃）
 *
 * 嵌套：if/each 可任意嵌套；each 内层作用域覆盖外层同名变量（经典 scope chain）。
 */

export interface RenderOptions {
  /** 缺失变量时 throw（默认 false → 渲染成空串并记 warning） */
  strict?: boolean;
  /** 对插值值做 prompt-injection 软转义（默认 true） */
  escapeInjection?: boolean;
  /** 可复用的局部模板 */
  partials?: Record<string, string>;
  /** 最大递归深度（防 partial 自引用死循环） */
  maxDepth?: number;
}

export interface RenderResult {
  text: string;
  /** 渲染中遇到的缺失变量（strict=false 时收集，便于调试） */
  missing: string[];
  /** 实际用到的变量路径（便于做"模板需要哪些输入"的静态分析） */
  used: string[];
}

type Token =
  | { t: 'text'; value: string }
  | { t: 'var'; path: string }
  | { t: 'comment' }
  | { t: 'partial'; name: string }
  | { t: 'open'; kind: 'if' | 'unless' | 'each'; expr: string }
  | { t: 'close'; kind: 'if' | 'unless' | 'each' };

type Node =
  | { n: 'text'; value: string }
  | { n: 'var'; path: string }
  | { n: 'partial'; name: string }
  | { n: 'if'; expr: string; negate: boolean; body: Node[] }
  | { n: 'each'; expr: string; body: Node[] };

@Injectable()
export class TemplateEngineService {
  private readonly logger = new Logger(TemplateEngineService.name);
  // 编译缓存：模板字符串 → AST（模板通常复用，省去重复 parse）
  private astCache = new Map<string, Node[]>();

  /**
   * 渲染模板。template 不可信内容应放在 data 里（会被转义），模板本身假定可信（来自 prompt 库）。
   */
  render(template: string, data: Record<string, any> = {}, opts: RenderOptions = {}): RenderResult {
    const ast = this.compile(template);
    const ctx: RenderCtx = {
      missing: [],
      used: [],
      strict: opts.strict ?? false,
      escape: opts.escapeInjection ?? true,
      partials: opts.partials ?? {},
      maxDepth: opts.maxDepth ?? 8,
      depth: 0,
    };
    const text = this.renderNodes(ast, [data], ctx);
    return { text, missing: dedupe(ctx.missing), used: dedupe(ctx.used) };
  }

  /** 只解析、不渲染 —— 用于静态分析模板声明了哪些变量 / partial */
  analyze(template: string): { variables: string[]; partials: string[]; blocks: number } {
    const ast = this.compile(template);
    const variables: string[] = [];
    const partials: string[] = [];
    let blocks = 0;
    const walk = (nodes: Node[]) => {
      for (const n of nodes) {
        if (n.n === 'var') variables.push(n.path);
        else if (n.n === 'partial') partials.push(n.name);
        else if (n.n === 'if') {
          variables.push(n.expr);
          blocks++;
          walk(n.body);
        } else if (n.n === 'each') {
          variables.push(n.expr);
          blocks++;
          walk(n.body);
        }
      }
    };
    walk(ast);
    return { variables: dedupe(variables), partials: dedupe(partials), blocks };
  }

  /** 估算 token（粗略：英文 ~4 char/token，中文 ~1.5 char/token，取混合启发） */
  estimateTokens(text: string): number {
    let cjk = 0;
    let other = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c >= 0x4e00 && c <= 0x9fff) cjk++;
      else other++;
    }
    return Math.ceil(cjk / 1.5 + other / 4);
  }

  // ─── compile ───

  private compile(template: string): Node[] {
    const cached = this.astCache.get(template);
    if (cached) return cached;
    const tokens = this.tokenize(template);
    const ast = this.parse(tokens);
    if (this.astCache.size > 500) this.astCache.clear(); // 简单防爆
    this.astCache.set(template, ast);
    return ast;
  }

  private tokenize(tpl: string): Token[] {
    const tokens: Token[] = [];
    const re = /\{\{([^}]*)\}\}/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tpl)) !== null) {
      if (m.index > last) tokens.push({ t: 'text', value: tpl.slice(last, m.index) });
      last = m.index + m[0].length;
      const raw = m[1].trim();
      tokens.push(this.classify(raw));
    }
    if (last < tpl.length) tokens.push({ t: 'text', value: tpl.slice(last) });
    return tokens;
  }

  private classify(raw: string): Token {
    if (raw.startsWith('!')) return { t: 'comment' };
    if (raw.startsWith('>')) return { t: 'partial', name: raw.slice(1).trim() };
    if (raw.startsWith('#')) {
      const [kw, ...rest] = raw.slice(1).trim().split(/\s+/);
      const expr = rest.join(' ').trim();
      if (kw === 'if') return { t: 'open', kind: 'if', expr };
      if (kw === 'unless') return { t: 'open', kind: 'unless', expr };
      if (kw === 'each') return { t: 'open', kind: 'each', expr };
      throw new TemplateError(`unknown block helper: #${kw}`);
    }
    if (raw.startsWith('/')) {
      const kw = raw.slice(1).trim();
      if (kw === 'if' || kw === 'unless' || kw === 'each') return { t: 'close', kind: kw };
      throw new TemplateError(`unknown close tag: /${kw}`);
    }
    return { t: 'var', path: raw };
  }

  private parse(tokens: Token[]): Node[] {
    let i = 0;
    const parseBlock = (stopKinds: ('if' | 'unless' | 'each')[]): Node[] => {
      const nodes: Node[] = [];
      while (i < tokens.length) {
        const tk = tokens[i];
        if (tk.t === 'close') {
          if (!stopKinds.includes(tk.kind)) {
            throw new TemplateError(`unexpected {{/${tk.kind}}}`);
          }
          return nodes;
        }
        i++;
        switch (tk.t) {
          case 'text':
            nodes.push({ n: 'text', value: tk.value });
            break;
          case 'var':
            nodes.push({ n: 'var', path: tk.path });
            break;
          case 'comment':
            break;
          case 'partial':
            nodes.push({ n: 'partial', name: tk.name });
            break;
          case 'open': {
            const body = parseBlock([tk.kind]);
            // consume matching close
            const close = tokens[i];
            if (!close || close.t !== 'close' || close.kind !== tk.kind) {
              throw new TemplateError(`unclosed {{#${tk.kind}}}`);
            }
            i++;
            if (tk.kind === 'each') nodes.push({ n: 'each', expr: tk.expr, body });
            else nodes.push({ n: 'if', expr: tk.expr, negate: tk.kind === 'unless', body });
            break;
          }
        }
      }
      if (stopKinds.length > 0) throw new TemplateError(`unclosed block: ${stopKinds.join('/')}`);
      return nodes;
    };
    return parseBlock([]);
  }

  // ─── render ───

  private renderNodes(nodes: Node[], scopes: any[], ctx: RenderCtx): string {
    let out = '';
    for (const node of nodes) {
      switch (node.n) {
        case 'text':
          out += node.value;
          break;
        case 'var':
          out += this.renderVar(node.path, scopes, ctx);
          break;
        case 'if': {
          const v = this.lookup(node.expr, scopes, ctx);
          const truthy = isTruthy(v);
          if (truthy !== node.negate) out += this.renderNodes(node.body, scopes, ctx);
          break;
        }
        case 'each': {
          const v = this.lookup(node.expr, scopes, ctx);
          if (Array.isArray(v)) {
            v.forEach((item, idx) => {
              const scope = {
                this: item,
                '@index': idx,
                '@first': idx === 0,
                '@last': idx === v.length - 1,
                ...(isObject(item) ? item : {}),
              };
              out += this.renderNodes(node.body, [scope, ...scopes], ctx);
            });
          }
          break;
        }
        case 'partial':
          out += this.renderPartial(node.name, scopes, ctx);
          break;
      }
    }
    return out;
  }

  private renderVar(path: string, scopes: any[], ctx: RenderCtx): string {
    const v = this.lookup(path, scopes, ctx);
    if (v === undefined || v === null) return '';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return ctx.escape ? softEscape(s) : s;
  }

  private renderPartial(name: string, scopes: any[], ctx: RenderCtx): string {
    const tpl = ctx.partials[name];
    if (tpl === undefined) {
      ctx.missing.push(`partial:${name}`);
      if (ctx.strict) throw new TemplateError(`missing partial: ${name}`);
      return '';
    }
    if (ctx.depth >= ctx.maxDepth) {
      this.logger.warn(`partial recursion limit hit at '${name}'`);
      return '';
    }
    ctx.depth++;
    const ast = this.compile(tpl);
    const r = this.renderNodes(ast, scopes, ctx);
    ctx.depth--;
    return r;
  }

  /** 在 scope 链里按点路径查值；最内层优先 */
  private lookup(path: string, scopes: any[], ctx: RenderCtx): any {
    ctx.used.push(path);
    // 字面量支持：'true' / 'false' / 数字 / 引号字符串
    const lit = parseLiteral(path);
    if (lit !== NO_LITERAL) return lit;

    const parts = path.split('.');
    for (const scope of scopes) {
      let cur = scope;
      let ok = true;
      for (const p of parts) {
        if (cur != null && typeof cur === 'object' && p in cur) {
          cur = cur[p];
        } else {
          ok = false;
          break;
        }
      }
      if (ok) return cur;
    }
    ctx.missing.push(path);
    if (ctx.strict) throw new TemplateError(`missing variable: ${path}`);
    return undefined;
  }
}

interface RenderCtx {
  missing: string[];
  used: string[];
  strict: boolean;
  escape: boolean;
  partials: Record<string, string>;
  maxDepth: number;
  depth: number;
}

export class TemplateError extends Error {
  constructor(msg: string) {
    super(`[template] ${msg}`);
    this.name = 'TemplateError';
  }
}

const NO_LITERAL = Symbol('no-literal');

function parseLiteral(s: string): any {
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return NO_LITERAL;
}

function isTruthy(v: any): boolean {
  if (v === undefined || v === null || v === false) return false;
  if (v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isObject(v)) return Object.keys(v).length > 0;
  return Boolean(v);
}

function isObject(v: any): boolean {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * prompt-injection 软转义 —— 不破坏可读性，但中和最常见的注入向量:
 *   - 三反引号围栏（用户想伪造 code block 结束）
 *   - "ignore previous instructions" 类指令前缀的换行轰炸（折叠 3+ 连续换行）
 * 注意：这不是安全边界（真正的边界是把用户内容放进独立 user turn），只是纵深防御。
 */
function softEscape(s: string): string {
  return s
    .replace(/```/g, "ʼʼʼ") // 用相似字形替换围栏，视觉无损但不再是合法 fence
    .replace(/\n{3,}/g, '\n\n');
}

function dedupe(arr: string[]): string[] {
  return [...new Set(arr)];
}
