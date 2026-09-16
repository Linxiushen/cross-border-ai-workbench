import { describe, it, expect } from 'vitest';
import {
  SwitchAction, FilterAction, MapExprAction, AggregateAction, SetVarsAction, TemplateAction, AssertAction,
} from './data-ops.action';
import { ActionContext } from '../types';

function ctx(upstream: Record<string, any> = {}, runInputs: Record<string, any> = {}): ActionContext {
  return { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream, runInputs };
}

describe('SwitchAction', () => {
  const a = new SwitchAction();
  it('matches a case', async () => {
    const r = await a.execute({ expr: 'in.outputs.tier', cases: ['high', 'low'] }, ctx({ in: { outputs: { tier: 'high' } } }));
    expect(r.outputs.branch).toBe('high');
  });
  it('falls to default', async () => {
    const r = await a.execute({ expr: "'mid'", cases: ['high', 'low'], default: 'other' }, ctx());
    expect(r.outputs.branch).toBe('other');
  });
  it('numeric value matched as string', async () => {
    const r = await a.execute({ expr: '1 + 1', cases: ['2'] }, ctx());
    expect(r.outputs.branch).toBe('2');
    expect(r.outputs.value).toBe(2);
  });
});

describe('FilterAction', () => {
  const a = new FilterAction();
  it('filters by predicate on item', async () => {
    const r = await a.execute({ input: [{ s: 0.9 }, { s: 0.3 }, { s: 0.7 }], predicate: 'item.s >= 0.7' }, ctx());
    expect(r.outputs.count).toBe(2);
    expect(r.outputs.removed).toBe(1);
    expect(r.outputs.result).toEqual([{ s: 0.9 }, { s: 0.7 }]);
  });
  it('predicate can use index', async () => {
    const r = await a.execute({ input: [10, 20, 30], predicate: 'index > 0' }, ctx());
    expect(r.outputs.result).toEqual([20, 30]);
  });
  it('non-array input → empty', async () => {
    const r = await a.execute({ input: null, predicate: 'true' }, ctx());
    expect(r.outputs.result).toEqual([]);
  });
});

describe('MapExprAction', () => {
  const a = new MapExprAction();
  it('maps each item', async () => {
    const r = await a.execute({ input: [{ t: 'A' }, { t: 'B' }], expr: 'item.t' }, ctx());
    expect(r.outputs.result).toEqual(['A', 'B']);
  });
  it('object projection + index', async () => {
    const r = await a.execute({ input: ['x', 'y'], expr: '{ v: item, i: index }' }, ctx());
    expect(r.outputs.result).toEqual([{ v: 'x', i: 0 }, { v: 'y', i: 1 }]);
  });
});

describe('AggregateAction', () => {
  const a = new AggregateAction();
  const arr = [{ p: 10 }, { p: 20 }, { p: 30 }];
  it('count', async () => expect((await a.execute({ input: arr, op: 'count' }, ctx())).outputs.result).toBe(3));
  it('sum by key', async () => expect((await a.execute({ input: arr, op: 'sum', key: 'p' }, ctx())).outputs.result).toBe(60));
  it('avg by key', async () => expect((await a.execute({ input: arr, op: 'avg', key: 'p' }, ctx())).outputs.result).toBe(20));
  it('min/max', async () => {
    expect((await a.execute({ input: arr, op: 'min', key: 'p' }, ctx())).outputs.result).toBe(10);
    expect((await a.execute({ input: arr, op: 'max', key: 'p' }, ctx())).outputs.result).toBe(30);
  });
  it('group_by', async () => {
    const r = await a.execute({ input: [{ c: 'a' }, { c: 'b' }, { c: 'a' }], op: 'group_by', key: 'c' }, ctx());
    expect(Object.keys(r.outputs.result)).toEqual(['a', 'b']);
    expect(r.outputs.result.a.length).toBe(2);
  });
  it('stats bundle', async () => {
    const r = await a.execute({ input: arr, op: 'stats', key: 'p' }, ctx());
    expect(r.outputs.result).toEqual({ count: 3, sum: 60, avg: 20, min: 10, max: 30 });
  });
});

describe('SetVarsAction', () => {
  const a = new SetVarsAction();
  it('computes named expressions', async () => {
    const r = await a.execute({ vars: { total: 'r.outputs.n * 2', label: "upper('hi')" } }, ctx({ r: { outputs: { n: 5 } } }));
    expect(r.outputs.total).toBe(10);
    expect(r.outputs.label).toBe('HI');
  });
  it('bad expr → null, no throw', async () => {
    const r = await a.execute({ vars: { x: '@@@' } }, ctx());
    expect(r.outputs.x).toBeNull();
  });
});

describe('TemplateAction', () => {
  const a = new TemplateAction();
  it('renders with expressions', async () => {
    const r = await a.execute({ template: '共 {{ r.outputs.n }} 条,均价 {{ round(r.outputs.avg, 1) }}' }, ctx({ r: { outputs: { n: 3, avg: 12.34 } } }));
    expect(r.outputs.text).toBe('共 3 条,均价 12.3');
  });
});

describe('AssertAction', () => {
  const a = new AssertAction();
  it('passes when true', async () => {
    const r = await a.execute({ condition: 'r.outputs.ok' }, ctx({ r: { outputs: { ok: true } } }));
    expect(r.outputs.ok).toBe(true);
  });
  it('throws when false', async () => {
    await expect(a.execute({ condition: '1 > 2', message: 'count too low' }, ctx())).rejects.toThrow('count too low');
  });
});
