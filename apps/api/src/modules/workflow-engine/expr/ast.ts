/**
 * 工作流表达式语言 —— AST 与 Token 定义。
 *
 * 这是一门安全的小型表达式语言（无 eval、无原型链逃逸），用于:
 *   - edge.when 条件路由
 *   - 节点 params 里的 {{ ... }} 插值（含函数/算术，不再只是 path 取值）
 *   - branch / switch / filter 等 agentic 节点的判定
 *
 * 语法（精度从低到高）:
 *   ternary    a ? b : c
 *   nullish    a ?? b
 *   or         a || b
 *   and        a && b
 *   equality   == !=
 *   compare    < <= > >=  in
 *   additive   + -
 *   multiply   * / %
 *   unary      ! -  + (prefix)
 *   postfix    member (.x) / index ([e]) / call (f(args))
 *   primary    number string bool null ident array '(' expr ')'
 */

export type TokenType =
  | 'number'
  | 'string'
  | 'ident'
  | 'punct' // 运算符 / 括号 / 逗号 / 点 等
  | 'eof';

export interface Token {
  type: TokenType;
  value: string;
  /** 源码起始位置（报错定位用） */
  pos: number;
}

// ─── AST ───
export type Expr =
  | NumberLit
  | StringLit
  | BoolLit
  | NullLit
  | Identifier
  | ArrayLit
  | ObjectLit
  | Member
  | Index
  | Call
  | Unary
  | Binary
  | Logical
  | Conditional;

export interface NumberLit { kind: 'number'; value: number; }
export interface StringLit { kind: 'string'; value: string; }
export interface BoolLit { kind: 'bool'; value: boolean; }
export interface NullLit { kind: 'null'; }
export interface Identifier { kind: 'ident'; name: string; }
export interface ArrayLit { kind: 'array'; items: Expr[]; }
export interface ObjectLit { kind: 'object'; props: Array<{ key: string; value: Expr }>; }
export interface Member { kind: 'member'; object: Expr; property: string; }
export interface Index { kind: 'index'; object: Expr; index: Expr; }
export interface Call { kind: 'call'; callee: Expr; args: Expr[]; }
export interface Unary { kind: 'unary'; op: '!' | '-' | '+'; operand: Expr; }
export interface Binary {
  kind: 'binary';
  op: '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in';
  left: Expr;
  right: Expr;
}
export interface Logical { kind: 'logical'; op: '&&' | '||' | '??'; left: Expr; right: Expr; }
export interface Conditional { kind: 'conditional'; test: Expr; consequent: Expr; alternate: Expr; }

/** 表达式语法错误（带源码位置） */
export class ExprError extends Error {
  constructor(message: string, public readonly pos?: number, public readonly source?: string) {
    super(`[expr] ${message}${pos != null ? ` @${pos}` : ''}`);
    this.name = 'ExprError';
  }
}
