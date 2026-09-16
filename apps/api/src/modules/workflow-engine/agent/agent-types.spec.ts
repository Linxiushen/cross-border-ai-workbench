import { describe, it, expect } from 'vitest';
import { safeParseJson, stringifyCompact, uniqueInOrder } from './agent-types';

describe('safeParseJson', () => {
  it('parses plain JSON object', () => {
    expect(safeParseJson('{"a":1,"b":"x"}')).toEqual({ a: 1, b: 'x' });
  });
  it('passes through an already-object value', () => {
    const o = { a: 1 };
    expect(safeParseJson(o)).toBe(o);
  });
  it('strips ```json fences', () => {
    expect(safeParseJson('```json\n{"q":"hello"}\n```')).toEqual({ q: 'hello' });
  });
  it('strips bare ``` fences', () => {
    expect(safeParseJson('```\n{"q":1}\n```')).toEqual({ q: 1 });
  });
  it('extracts object from surrounding prose', () => {
    expect(safeParseJson('Here you go: {"x":2} hope that helps')).toEqual({ x: 2 });
  });
  it('repairs single quotes and trailing commas', () => {
    expect(safeParseJson("{'a': 1, 'b': 2,}")).toEqual({ a: 1, b: 2 });
  });
  it('returns fallback on hopeless input', () => {
    expect(safeParseJson('not json at all', { def: true })).toEqual({ def: true });
  });
  it('returns fallback on null/empty', () => {
    expect(safeParseJson(null)).toEqual({});
    expect(safeParseJson('   ')).toEqual({});
  });
});

describe('stringifyCompact', () => {
  it('passes short strings through', () => {
    expect(stringifyCompact('hi')).toBe('hi');
  });
  it('JSON-stringifies objects', () => {
    expect(stringifyCompact({ a: 1 })).toBe('{"a":1}');
  });
  it('truncates with suffix', () => {
    const s = stringifyCompact('x'.repeat(100), 10);
    expect(s.startsWith('xxxxxxxxxx')).toBe(true);
    expect(s).toContain('+90 chars');
  });
  it('handles null/undefined', () => {
    expect(stringifyCompact(null)).toBe('null');
    expect(stringifyCompact(undefined)).toBe('undefined');
  });
});

describe('uniqueInOrder', () => {
  it('dedups preserving first-seen order', () => {
    expect(uniqueInOrder(['a', 'b', 'a', 'c', 'b'])).toEqual(['a', 'b', 'c']);
  });
  it('empty → empty', () => {
    expect(uniqueInOrder([])).toEqual([]);
  });
});
