import { Token, ExprError } from './ast';

/**
 * Lexer —— 把表达式源码切成 token 流。零依赖、确定性。
 *
 * 识别:
 *   - 数字: 123 / 12.5 / .5 / 1e3
 *   - 字符串: '...' 或 "..."（支持 \n \t \\ \' \" \/ 转义）
 *   - 标识符: [A-Za-z_$][A-Za-z0-9_$]*
 *   - 多字符运算符: == != <= >= && || ?? （优先于单字符）
 *   - 单字符: + - * / % < > ! ( ) [ ] { } , . : ?
 *   - 空白被跳过
 */

const TWO_CHAR = new Set(['==', '!=', '<=', '>=', '&&', '||', '??']);
const ONE_CHAR = new Set(['+', '-', '*', '/', '%', '<', '>', '!', '(', ')', '[', ']', '{', '}', ',', '.', ':', '?']);

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = src.length;

  const isDigit = (c: string) => c >= '0' && c <= '9';
  const isIdentStart = (c: string) => /[A-Za-z_$]/.test(c);
  const isIdentPart = (c: string) => /[A-Za-z0-9_$]/.test(c);

  while (i < n) {
    const c = src[i];

    // 空白
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }

    // 字符串
    if (c === '"' || c === "'") {
      const quote = c;
      const start = i;
      i++;
      let str = '';
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') {
          const esc = src[i + 1];
          str += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'r' ? '\r' : esc ?? '';
          i += 2;
        } else {
          str += src[i];
          i++;
        }
      }
      if (i >= n) throw new ExprError('unterminated string', start, src);
      i++; // 跳过收尾引号
      tokens.push({ type: 'string', value: str, pos: start });
      continue;
    }

    // 数字（含 .5 与 1e3）。
    // '.' 前导小数(.5)有歧义:在 `items.1` 里 '.' 是成员访问而非小数点。
    // 规则:仅当 '.' 不是紧跟在一个"操作数"(ident/number/string/)/])之后时,才当小数起始。
    const prev = tokens[tokens.length - 1];
    const afterOperand = !!prev && (
      prev.type === 'number' || prev.type === 'string' || prev.type === 'ident' ||
      (prev.type === 'punct' && (prev.value === ')' || prev.value === ']'))
    );
    if (isDigit(c) || (c === '.' && isDigit(src[i + 1] ?? '') && !afterOperand)) {
      const start = i;
      while (i < n && isDigit(src[i])) i++;
      // 只有 '.' 后跟数字才算小数点;否则保留给成员访问(如 1.name → 1 . name)
      if (src[i] === '.' && isDigit(src[i + 1] ?? '')) {
        i++;
        while (i < n && isDigit(src[i])) i++;
      }
      if (src[i] === 'e' || src[i] === 'E') {
        i++;
        if (src[i] === '+' || src[i] === '-') i++;
        while (i < n && isDigit(src[i])) i++;
      }
      tokens.push({ type: 'number', value: src.slice(start, i), pos: start });
      continue;
    }

    // 标识符 / 关键字
    if (isIdentStart(c)) {
      const start = i;
      while (i < n && isIdentPart(src[i])) i++;
      tokens.push({ type: 'ident', value: src.slice(start, i), pos: start });
      continue;
    }

    // 两字符运算符
    const two = src.slice(i, i + 2);
    if (TWO_CHAR.has(two)) {
      tokens.push({ type: 'punct', value: two, pos: i });
      i += 2;
      continue;
    }

    // 单字符运算符 / 标点
    if (ONE_CHAR.has(c)) {
      tokens.push({ type: 'punct', value: c, pos: i });
      i++;
      continue;
    }

    throw new ExprError(`unexpected character '${c}'`, i, src);
  }

  tokens.push({ type: 'eof', value: '', pos: n });
  return tokens;
}
