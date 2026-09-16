import { Token, Expr, ExprError } from './ast';
import { tokenize } from './lexer';

/**
 * Parser —— token 流 → AST。递归下降 + 优先级爬升。
 *
 * 优先级（低→高）: ternary → ?? → || → && → equality → compare → additive → multiply → unary → postfix → primary
 */
export function parse(src: string): Expr {
  const tokens = tokenize(src);
  const p = new Parser(tokens, src);
  const expr = p.parseExpression();
  p.expectEof();
  return expr;
}

class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[], private readonly src: string) {}

  private peek(): Token { return this.tokens[this.i]; }
  private next(): Token { return this.tokens[this.i++]; }
  private isPunct(v: string): boolean { const t = this.peek(); return t.type === 'punct' && t.value === v; }
  private eat(v: string): boolean { if (this.isPunct(v)) { this.i++; return true; } return false; }
  private expect(v: string): void {
    if (!this.eat(v)) throw new ExprError(`expected '${v}' but got '${this.peek().value || 'EOF'}'`, this.peek().pos, this.src);
  }
  expectEof(): void {
    if (this.peek().type !== 'eof') throw new ExprError(`unexpected '${this.peek().value}'`, this.peek().pos, this.src);
  }

  parseExpression(): Expr { return this.parseTernary(); }

  private parseTernary(): Expr {
    const test = this.parseNullish();
    if (this.eat('?')) {
      const consequent = this.parseExpression();
      this.expect(':');
      const alternate = this.parseExpression();
      return { kind: 'conditional', test, consequent, alternate };
    }
    return test;
  }

  private parseNullish(): Expr {
    let left = this.parseOr();
    while (this.isPunct('??')) { this.next(); const right = this.parseOr(); left = { kind: 'logical', op: '??', left, right }; }
    return left;
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.isPunct('||')) { this.next(); const right = this.parseAnd(); left = { kind: 'logical', op: '||', left, right }; }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseEquality();
    while (this.isPunct('&&')) { this.next(); const right = this.parseEquality(); left = { kind: 'logical', op: '&&', left, right }; }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseCompare();
    while (this.isPunct('==') || this.isPunct('!=')) {
      const op = this.next().value as '==' | '!=';
      const right = this.parseCompare();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseCompare(): Expr {
    let left = this.parseAdditive();
    for (;;) {
      const t = this.peek();
      if (t.type === 'punct' && (t.value === '<' || t.value === '<=' || t.value === '>' || t.value === '>=')) {
        this.next();
        const right = this.parseAdditive();
        left = { kind: 'binary', op: t.value as any, left, right };
      } else if (t.type === 'ident' && t.value === 'in') {
        this.next();
        const right = this.parseAdditive();
        left = { kind: 'binary', op: 'in', left, right };
      } else break;
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiply();
    while (this.isPunct('+') || this.isPunct('-')) {
      const op = this.next().value as '+' | '-';
      const right = this.parseMultiply();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMultiply(): Expr {
    let left = this.parseUnary();
    while (this.isPunct('*') || this.isPunct('/') || this.isPunct('%')) {
      const op = this.next().value as '*' | '/' | '%';
      const right = this.parseUnary();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.isPunct('!') || this.isPunct('-') || this.isPunct('+')) {
      const op = this.next().value as '!' | '-' | '+';
      return { kind: 'unary', op, operand: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.eat('.')) {
        const t = this.next();
        if (t.type === 'ident') {
          expr = { kind: 'member', object: expr, property: t.value };
        } else if (t.type === 'number' && /^\d+$/.test(t.value)) {
          // 兼容点式数字下标: a.0.b ≡ a[0].b
          expr = { kind: 'index', object: expr, index: { kind: 'number', value: Number(t.value) } };
        } else {
          throw new ExprError(`expected property name after '.'`, t.pos, this.src);
        }
      } else if (this.eat('[')) {
        const index = this.parseExpression();
        this.expect(']');
        expr = { kind: 'index', object: expr, index };
      } else if (this.eat('(')) {
        const args: Expr[] = [];
        if (!this.isPunct(')')) {
          do { args.push(this.parseExpression()); } while (this.eat(','));
        }
        this.expect(')');
        expr = { kind: 'call', callee: expr, args };
      } else break;
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const t = this.peek();

    if (t.type === 'number') { this.next(); return { kind: 'number', value: Number(t.value) }; }
    if (t.type === 'string') { this.next(); return { kind: 'string', value: t.value }; }

    if (t.type === 'ident') {
      this.next();
      if (t.value === 'true') return { kind: 'bool', value: true };
      if (t.value === 'false') return { kind: 'bool', value: false };
      if (t.value === 'null') return { kind: 'null' };
      return { kind: 'ident', name: t.value };
    }

    if (this.eat('(')) {
      const e = this.parseExpression();
      this.expect(')');
      return e;
    }

    // 数组字面量 [a, b, c]
    if (this.eat('[')) {
      const items: Expr[] = [];
      if (!this.isPunct(']')) {
        do { items.push(this.parseExpression()); } while (this.eat(','));
      }
      this.expect(']');
      return { kind: 'array', items };
    }

    // 对象字面量 { key: expr, "k2": expr }
    if (this.eat('{')) {
      const props: Array<{ key: string; value: Expr }> = [];
      if (!this.isPunct('}')) {
        do {
          const kt = this.next();
          if (kt.type !== 'ident' && kt.type !== 'string') {
            throw new ExprError('expected object key', kt.pos, this.src);
          }
          this.expect(':');
          props.push({ key: kt.value, value: this.parseExpression() });
        } while (this.eat(','));
      }
      this.expect('}');
      return { kind: 'object', props };
    }

    throw new ExprError(`unexpected token '${t.value || 'EOF'}'`, t.pos, this.src);
  }
}
