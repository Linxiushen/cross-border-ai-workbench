import { describe, it, expect } from 'vitest';
import { FUNCTIONS as F, hasFunction } from './functions';

describe('stdlib — general/type', () => {
  it('len', () => { expect(F.len([1, 2])).toBe(2); expect(F.len('abc')).toBe(3); expect(F.len({ a: 1 })).toBe(1); expect(F.len(null)).toBe(0); });
  it('coalesce', () => { expect(F.coalesce(null, undefined, 'x')).toBe('x'); expect(F.coalesce(null)).toBe(null); });
  it('default', () => { expect(F.default('', 'd')).toBe('d'); expect(F.default(0, 'd')).toBe(0); expect(F.default('v', 'd')).toBe('v'); });
  it('type', () => { expect(F.type(null)).toBe('null'); expect(F.type([])).toBe('array'); expect(F.type(1)).toBe('number'); expect(F.type('s')).toBe('string'); });
  it('isEmpty', () => { expect(F.isEmpty('')).toBe(true); expect(F.isEmpty([])).toBe(true); expect(F.isEmpty({})).toBe(true); expect(F.isEmpty('x')).toBe(false); });
  it('isNil', () => { expect(F.isNil(null)).toBe(true); expect(F.isNil(0)).toBe(false); });
  it('num/str/bool', () => { expect(F.num('12')).toBe(12); expect(F.str(12)).toBe('12'); expect(F.str({ a: 1 })).toBe('{"a":1}'); expect(F.bool(0)).toBe(false); });
});

describe('stdlib — string', () => {
  it('upper/lower/trim', () => { expect(F.upper('aB')).toBe('AB'); expect(F.lower('aB')).toBe('ab'); expect(F.trim('  x ')).toBe('x'); });
  it('contains works on string and array', () => { expect(F.contains('hello', 'ell')).toBe(true); expect(F.contains([1, 2], 2)).toBe(true); });
  it('startsWith/endsWith', () => { expect(F.startsWith('abc', 'ab')).toBe(true); expect(F.endsWith('abc', 'bc')).toBe(true); });
  it('replace replaces all', () => expect(F.replace('a.b.c', '.', '-')).toBe('a-b-c'));
  it('split', () => expect(F.split('a,b', ',')).toEqual(['a', 'b']));
  it('slice/substr', () => { expect(F.slice('hello', 0, 2)).toBe('he'); expect(F.slice([1, 2, 3], 1)).toEqual([2, 3]); });
  it('matches regex', () => { expect(F.matches('abc123', '\\d+')).toBe(true); expect(F.matches('abc', '\\d+')).toBe(false); expect(F.matches('x', '[')).toBe(false); });
  it('capitalize/truncate', () => { expect(F.capitalize('hello')).toBe('Hello'); expect(F.truncate('hello world', 5)).toBe('hello…'); expect(F.truncate('hi', 5)).toBe('hi'); });
  it('padStart', () => expect(F.padStart('7', 3, '0')).toBe('007'));
});

describe('stdlib — math', () => {
  it('abs/round/floor/ceil', () => { expect(F.abs(-3)).toBe(3); expect(F.round(2.345, 2)).toBe(2.35); expect(F.floor(2.9)).toBe(2); expect(F.ceil(2.1)).toBe(3); });
  it('min/max accept list or varargs', () => { expect(F.min([3, 1, 2])).toBe(1); expect(F.max(3, 5, 1)).toBe(5); });
  it('clamp', () => { expect(F.clamp(5, 0, 3)).toBe(3); expect(F.clamp(-1, 0, 3)).toBe(0); expect(F.clamp(2, 0, 3)).toBe(2); });
  it('pow/mod', () => { expect(F.pow(2, 10)).toBe(1024); expect(F.mod(10, 3)).toBe(1); });
});

describe('stdlib — array', () => {
  it('first/last', () => { expect(F.first([1, 2])).toBe(1); expect(F.last([1, 2])).toBe(2); expect(F.first([])).toBe(null); });
  it('sum/avg/count', () => { expect(F.sum([1, 2, 3])).toBe(6); expect(F.avg([2, 4])).toBe(3); expect(F.count([1, 2])).toBe(2); });
  it('join', () => expect(F.join(['a', 'b'], '-')).toBe('a-b'));
  it('unique', () => expect(F.unique([1, 1, 2])).toEqual([1, 2]));
  it('reverse string and array', () => { expect(F.reverse('abc')).toBe('cba'); expect(F.reverse([1, 2])).toEqual([2, 1]); });
  it('sort', () => expect(F.sort([3, 1, 2])).toEqual([1, 2, 3]));
  it('flatten', () => expect(F.flatten([[1], [2, 3]])).toEqual([1, 2, 3]));
  it('range', () => expect(F.range(0, 3)).toEqual([0, 1, 2]));
  it('pluck', () => expect(F.pluck([{ x: 1 }, { x: 2 }], 'x')).toEqual([1, 2]));
  it('at/includes', () => { expect(F.at([1, 2, 3], 1)).toBe(2); expect(F.includes([1, 2], 2)).toBe(true); });
});

describe('stdlib — object/json/date', () => {
  it('keys/values', () => { expect(F.keys({ a: 1, b: 2 })).toEqual(['a', 'b']); expect(F.values({ a: 1 })).toEqual([1]); });
  it('get with dotted path + default', () => { expect(F.get({ a: { b: 5 } }, 'a.b')).toBe(5); expect(F.get({}, 'a.b', 'd')).toBe('d'); });
  it('has', () => { expect(F.has({ a: 1 }, 'a')).toBe(true); expect(F.has({}, 'a')).toBe(false); });
  it('merge', () => expect(F.merge({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 }));
  it('jsonParse/jsonStringify', () => { expect(F.jsonParse('{"a":1}')).toEqual({ a: 1 }); expect(F.jsonParse('bad')).toBe(null); expect(F.jsonStringify({ a: 1 })).toBe('{"a":1}'); });
  it('formatDate', () => { expect(F.formatDate('2026-05-27T10:00:00Z')).toBe('2026-05-27'); expect(F.formatDate('bad')).toBe(''); });
  it('now/nowIso are callable', () => { expect(typeof F.now()).toBe('number'); expect(F.nowIso()).toContain('T'); });
});

describe('hasFunction', () => {
  it('whitelist membership', () => { expect(hasFunction('len')).toBe(true); expect(hasFunction('toString')).toBe(false); expect(hasFunction('__proto__')).toBe(false); });
});
