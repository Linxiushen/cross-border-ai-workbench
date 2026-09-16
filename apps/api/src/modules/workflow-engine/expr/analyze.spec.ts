import { describe, it, expect } from 'vitest';
import { analyzeExpression, extractTemplateExprs } from './analyze';

describe('analyzeExpression', () => {
  it('collects root refs from member chains', () => {
    const a = analyzeExpression('step1.outputs.n + inputs.x');
    expect(a.refs.sort()).toEqual(['inputs', 'step1']);
  });
  it('collects function calls + flags unknown', () => {
    const a = analyzeExpression('round(avg(xs), 2) + frobnicate(1)');
    expect(a.calls.sort()).toEqual(['avg', 'frobnicate', 'round']);
    expect(a.unknownFns).toEqual(['frobnicate']);
    expect(a.refs).toContain('xs');
  });
  it('keywords are not refs', () => {
    const a = analyzeExpression('a == true || b == null');
    expect(a.refs.sort()).toEqual(['a', 'b']);
  });
  it('index + array + ternary traversed', () => {
    const a = analyzeExpression('arr[i] > 0 ? hi.x : lo.y');
    expect(a.refs.sort()).toEqual(['arr', 'hi', 'i', 'lo']);
  });
  it('bad expr → empty (no throw)', () => {
    expect(analyzeExpression('a +')).toEqual({ refs: [], calls: [], unknownFns: [] });
  });
});

describe('extractTemplateExprs', () => {
  it('pulls all {{ }} inner exprs', () => {
    expect(extractTemplateExprs('a={{ x.y }} b={{ f(z) }}')).toEqual(['x.y', 'f(z)']);
  });
  it('none → empty', () => {
    expect(extractTemplateExprs('plain text')).toEqual([]);
  });
});
