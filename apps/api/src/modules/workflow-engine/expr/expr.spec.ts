import { describe, it, expect } from 'vitest';
import { evaluateExpression, evalBoolean, interpolate, interpolateDeep, buildScope, validateExpression } from './index';
import { parse } from './parser';
import { tokenize } from './lexer';
import { ExprError } from './ast';

const ev = (src: string, scope: any = {}) => evaluateExpression(src, scope);

describe('lexer', () => {
  it('numbers: int / float / .5 / 1e3', () => {
    expect(tokenize('1').length).toBe(2); // number + eof
    expect(ev('1')).toBe(1);
    expect(ev('12.5')).toBe(12.5);
    expect(ev('.5')).toBe(0.5);
    expect(ev('1e3')).toBe(1000);
    expect(ev('2.5e-1')).toBe(0.25);
  });
  it('strings with escapes', () => {
    expect(ev("'hi'")).toBe('hi');
    expect(ev('"hi"')).toBe('hi');
    expect(ev("'a\\nb'")).toBe('a\nb');
    expect(ev("'it\\'s'")).toBe("it's");
  });
  it('two-char operators tokenized before single', () => {
    expect(ev('1 == 1')).toBe(true);
    expect(ev('1 <= 2')).toBe(true);
  });
  it('unterminated string throws', () => {
    expect(() => tokenize("'abc")).toThrow(ExprError);
  });
  it('unexpected char throws', () => {
    expect(() => tokenize('1 @ 2')).toThrow(ExprError);
  });
});

describe('arithmetic + precedence', () => {
  it('mul before add', () => expect(ev('2 + 3 * 4')).toBe(14));
  it('parens override', () => expect(ev('(2 + 3) * 4')).toBe(20));
  it('subtraction / division', () => { expect(ev('10 - 3')).toBe(7); expect(ev('10 / 4')).toBe(2.5); });
  it('modulo', () => expect(ev('10 % 3')).toBe(1));
  it('div by zero → 0 (safe)', () => { expect(ev('5 / 0')).toBe(0); expect(ev('5 % 0')).toBe(0); });
  it('unary minus', () => expect(ev('-5 + 2')).toBe(-3));
  it('string concat with +', () => expect(ev("'a' + 'b' + 1")).toBe('ab1'));
});

describe('comparison + logical', () => {
  it('comparisons', () => {
    expect(ev('3 > 2')).toBe(true);
    expect(ev('3 < 2')).toBe(false);
    expect(ev('2 >= 2')).toBe(true);
    expect(ev('2 != 3')).toBe(true);
    expect(ev('2 == 2')).toBe(true);
  });
  it('loose equality across number/string', () => {
    expect(ev("'2' == 2")).toBe(true);
    expect(ev('null == null')).toBe(true);
  });
  it('&& || precedence (&& binds tighter)', () => {
    expect(ev('true || false && false')).toBe(true);
    expect(ev('(true || false) && false')).toBe(false);
  });
  it('! negation', () => { expect(ev('!false')).toBe(true); expect(ev('!0')).toBe(true); expect(ev('![]')).toBe(true); });
  it('&& returns operands (short-circuit value)', () => {
    expect(ev('true && 5')).toBe(5);
    expect(ev('false && 5')).toBe(false);
  });
  it('|| returns first truthy', () => {
    expect(ev("'' || 'fallback'")).toBe('fallback');
    expect(ev("'x' || 'y'")).toBe('x');
  });
  it('?? nullish (only null/undefined trigger)', () => {
    expect(ev('null ?? 7')).toBe(7);
    expect(ev('0 ?? 7')).toBe(0);
    expect(ev("'' ?? 7")).toBe('');
  });
  it('ternary', () => {
    expect(ev('3 > 2 ? "yes" : "no"')).toBe('yes');
    expect(ev('1 > 2 ? "yes" : "no"')).toBe('no');
  });
});

describe('identifiers + member/index access', () => {
  const scope = buildScope({
    upstream: { step1: { outputs: { count: 12, items: [{ name: 'a' }, { name: 'b' }] } } },
    runInputs: { region: 'US' },
  });
  it('bare node id path', () => expect(ev('step1.outputs.count', scope)).toBe(12));
  it('inputs path', () => expect(ev('inputs.region', scope)).toBe('US'));
  it('$ root', () => expect(ev('$.step1.outputs.count', scope)).toBe(12));
  it('array index', () => expect(ev('step1.outputs.items[0].name', scope)).toBe('a'));
  it('computed index', () => expect(ev('step1.outputs.items[1].name', scope)).toBe('b'));
  it('missing → undefined, no throw', () => expect(ev('step1.nope.deep', scope)).toBeUndefined());
  it('unknown ident → undefined', () => expect(ev('ghost', scope)).toBeUndefined());
  it('comparison on resolved path', () => expect(ev('step1.outputs.count > 10', scope)).toBe(true));
});

describe('arrays + objects literals', () => {
  it('array literal', () => expect(ev('[1, 2, 3]')).toEqual([1, 2, 3]));
  it('object literal', () => expect(ev('{ a: 1, b: "x" }')).toEqual({ a: 1, b: 'x' }));
  it('nested', () => expect(ev('{ list: [1, 2], n: 1 + 1 }')).toEqual({ list: [1, 2], n: 2 }));
});

describe('function calls', () => {
  it('len / sum / avg', () => {
    expect(ev('len([1,2,3])')).toBe(3);
    expect(ev('sum([1,2,3])')).toBe(6);
    expect(ev('avg([2,4])')).toBe(3);
  });
  it('string fns', () => {
    expect(ev("upper('abc')")).toBe('ABC');
    expect(ev("contains('hello world', 'world')")).toBe(true);
    expect(ev("replace('a-b-c', '-', '_')")).toBe('a_b_c');
  });
  it('coalesce / default', () => {
    expect(ev('coalesce(null, null, 3)')).toBe(3);
    expect(ev("default('', 'x')")).toBe('x');
    expect(ev("default('y', 'x')")).toBe('y');
  });
  it('nested calls + args are expressions', () => {
    expect(ev('round(avg([1,2,4]), 2)')).toBe(2.33);
    expect(ev("len(split('a,b,c', ','))")).toBe(3);
  });
  it('unknown function throws', () => {
    expect(() => ev('frobnicate(1)')).toThrow(ExprError);
  });
});

describe('in operator', () => {
  it('array membership', () => expect(ev("2 in [1,2,3]")).toBe(true));
  it('object key', () => expect(ev("'a' in { a: 1 }")).toBe(true));
  it('substring', () => expect(ev("'ell' in 'hello'")).toBe(true));
});

describe('security sandbox', () => {
  it('blocks __proto__ access', () => {
    expect(ev('x.__proto__', { x: {} })).toBeUndefined();
  });
  it('blocks constructor access (no Function escape)', () => {
    expect(ev('x.constructor', { x: {} })).toBeUndefined();
    expect(ev('x.constructor.constructor', { x: {} })).toBeUndefined();
  });
  it('does not expose object methods', () => {
    expect(ev('x.hasOwnProperty', { x: {} })).toBeUndefined();
  });
  it('cannot call non-whitelisted functions', () => {
    // even if scope holds a function, call only allows whitelist names
    expect(() => ev('evil()', { evil: () => 1 })).toThrow(ExprError);
  });
});

describe('interpolate', () => {
  const scope = buildScope({ upstream: { a: { outputs: { url: 'http://x', n: 5 } } } });
  it('whole-string template keeps type', () => {
    expect(interpolate('{{ a.outputs.n }}', scope)).toBe(5);
    expect(interpolate('{{ a.outputs }}', scope)).toEqual({ url: 'http://x', n: 5 });
  });
  it('mixed text stringifies', () => {
    expect(interpolate('count={{ a.outputs.n }}!', scope)).toBe('count=5!');
  });
  it('expression inside braces (not just path)', () => {
    expect(interpolate('{{ a.outputs.n * 2 + 1 }}', scope)).toBe(11);
    expect(interpolate("{{ upper('hi') }}", scope)).toBe('HI');
  });
  it('bad expression片段保留原样,不炸', () => {
    expect(interpolate('x={{ %%% }}', scope)).toBe('x={{ %%% }}');
  });
  it('interpolateDeep handles nested objects/arrays', () => {
    const out = interpolateDeep({ u: '{{ a.outputs.url }}', list: ['{{ a.outputs.n }}'] }, scope);
    // 整串模板保留类型：n 求值为数字 5（非 '5'）
    expect(out).toEqual({ u: 'http://x', list: [5] });
  });
});

describe('evalBoolean (edge.when / branch)', () => {
  const scope = buildScope({ upstream: { r: { outputs: { count: 3 } } } });
  it('empty → true (fail-open)', () => { expect(evalBoolean('', scope)).toBe(true); expect(evalBoolean(undefined, scope)).toBe(true); });
  it('comparison', () => expect(evalBoolean('r.outputs.count > 1', scope)).toBe(true));
  it('with template braces stripped works either way', () => {
    expect(evalBoolean('r.outputs.count == 3', scope)).toBe(true);
  });
  it('bad expr → default true', () => expect(evalBoolean('@@@', scope)).toBe(true));
  it('array/object truthiness', () => {
    expect(evalBoolean('[1]', scope)).toBe(true);
    expect(evalBoolean('[]', scope)).toBe(false);
  });
});

describe('parser errors', () => {
  it('missing paren', () => expect(() => parse('(1 + 2')).toThrow(ExprError));
  it('trailing junk', () => expect(() => parse('1 2')).toThrow(ExprError));
  it('dangling operator', () => expect(() => parse('1 +')).toThrow(ExprError));
});

describe('validateExpression', () => {
  it('valid', () => expect(validateExpression('a.b > 1').ok).toBe(true));
  it('invalid', () => { const r = validateExpression('a.'); expect(r.ok).toBe(false); expect(r.error).toBeTruthy(); });
});
