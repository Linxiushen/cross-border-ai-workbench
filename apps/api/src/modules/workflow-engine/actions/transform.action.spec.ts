import { describe, it, expect } from 'vitest';
import { TransformAction } from './transform.action';
import { ActionContext } from '../types';

const ctx: ActionContext = { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream: {}, runInputs: {} };
const action = new TransformAction();

async function run(input: any, operations: any[]) {
  const r = await action.execute({ input, operations }, ctx);
  return r.outputs.result;
}

describe('TransformAction', () => {
  it('pick / omit', async () => {
    expect(await run({ a: 1, b: 2, c: 3 }, [{ op: 'pick', keys: ['a', 'c'] }])).toEqual({ a: 1, c: 3 });
    expect(await run({ a: 1, b: 2, c: 3 }, [{ op: 'omit', keys: ['b'] }])).toEqual({ a: 1, c: 3 });
  });

  it('map 提取字段', async () => {
    const data = [{ name: 'x', v: 1 }, { name: 'y', v: 2 }];
    expect(await run(data, [{ op: 'map', expr: 'name' }])).toEqual(['x', 'y']);
  });

  it('filter_eq / filter_gt / filter_lt', async () => {
    const data = [{ s: 'a', n: 5 }, { s: 'b', n: 15 }, { s: 'a', n: 25 }];
    expect(await run(data, [{ op: 'filter_eq', key: 's', value: 'a' }])).toHaveLength(2);
    expect(await run(data, [{ op: 'filter_gt', key: 'n', value: 10 }])).toHaveLength(2);
    expect(await run(data, [{ op: 'filter_lt', key: 'n', value: 10 }])).toHaveLength(1);
  });

  it('sort_by asc/desc', async () => {
    const data = [{ n: 3 }, { n: 1 }, { n: 2 }];
    expect((await run(data, [{ op: 'sort_by', key: 'n' }])).map((x: any) => x.n)).toEqual([1, 2, 3]);
    expect((await run(data, [{ op: 'sort_by', key: 'n', order: 'desc' }])).map((x: any) => x.n)).toEqual([3, 2, 1]);
  });

  it('take / unique', async () => {
    expect(await run([1, 2, 3, 4, 5], [{ op: 'take', n: 2 }])).toEqual([1, 2]);
    expect(await run([1, 1, 2, 2, 3], [{ op: 'unique' }])).toEqual([1, 2, 3]);
    expect(await run([{ k: 'a' }, { k: 'a' }, { k: 'b' }], [{ op: 'unique', key: 'k' }])).toHaveLength(2);
  });

  it('count / sum', async () => {
    expect(await run([1, 2, 3], [{ op: 'count' }])).toBe(3);
    expect(await run([{ v: 10 }, { v: 20 }], [{ op: 'sum', key: 'v' }])).toBe(30);
    expect(await run([1, 2, 3], [{ op: 'sum' }])).toBe(6);
  });

  it('string ops', async () => {
    expect(await run('  HeLLo  ', [{ op: 'trim' }, { op: 'lower' }])).toBe('hello');
    expect(await run('hi', [{ op: 'upper' }])).toBe('HI');
  });

  it('join', async () => {
    expect(await run(['a', 'b', 'c'], [{ op: 'join', sep: '-' }])).toBe('a-b-c');
  });

  it('json_parse / json_stringify', async () => {
    expect(await run('{"x":1}', [{ op: 'json_parse' }])).toEqual({ x: 1 });
    expect(await run({ x: 1 }, [{ op: 'json_stringify' }])).toBe('{"x":1}');
  });

  it('default 仅在 null/空时生效', async () => {
    expect(await run(null, [{ op: 'default', value: 'fallback' }])).toBe('fallback');
    expect(await run('', [{ op: 'default', value: 'fallback' }])).toBe('fallback');
    expect(await run('real', [{ op: 'default', value: 'fallback' }])).toBe('real');
  });

  it('链式组合: filter → sort → take → map', async () => {
    const data = [{ name: 'a', score: 10 }, { name: 'b', score: 80 }, { name: 'c', score: 50 }, { name: 'd', score: 5 }];
    const result = await run(data, [
      { op: 'filter_gt', key: 'score', value: 8 },
      { op: 'sort_by', key: 'score', order: 'desc' },
      { op: 'take', n: 2 },
      { op: 'map', expr: 'name' },
    ]);
    expect(result).toEqual(['b', 'c']);
  });

  it('未知 op 抛错', async () => {
    await expect(run([], [{ op: 'nonsense' }])).rejects.toThrow(/unknown transform op/);
  });
});
