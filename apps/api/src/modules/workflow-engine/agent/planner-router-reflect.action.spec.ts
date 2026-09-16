import { describe, it, expect } from 'vitest';
import { PlannerAction } from './planner.action';
import { RouterAction } from './router.action';
import { ReflectAction } from './reflect.action';
import { ActionContext } from '../types';

const ctx: ActionContext = { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream: {}, runInputs: {} };

function fakeStructured(result: { ok: true; data: any } | { ok: false; error: string }) {
  const calls: any[] = [];
  return {
    calls,
    completeZod: async (input: any) => { calls.push(input); return { ...result, tries: 1 } as any; },
  } as any;
}
const noTools = { list: () => [], get: () => undefined, dispatch: async () => ({ outputs: {} }) } as any;

describe('PlannerAction', () => {
  it('returns ordered steps + titles', async () => {
    const s = fakeStructured({
      ok: true,
      data: {
        rationale: '先调研后产出',
        steps: [
          { title: '调研竞品', detail: '...', suggested_tool: 'knowledge_search' },
          { title: '生成 listing', detail: '...', suggested_tool: 'listing_generate' },
        ],
      },
    });
    const a = new PlannerAction(s, noTools);
    const r = await a.execute({ goal: '上架新品' }, ctx);
    expect(r.outputs.count).toBe(2);
    expect(r.outputs.titles).toEqual(['调研竞品', '生成 listing']);
    expect(r.outputs.rationale).toContain('调研');
  });
  it('caps steps to maxSteps', async () => {
    const steps = Array.from({ length: 10 }, (_, i) => ({ title: `s${i}`, detail: 'd' }));
    const a = new PlannerAction(fakeStructured({ ok: true, data: { rationale: 'r', steps } }), noTools);
    const r = await a.execute({ goal: 'g', maxSteps: 3 }, ctx);
    expect(r.outputs.count).toBe(3);
  });
  it('empty goal throws', async () => {
    const a = new PlannerAction(fakeStructured({ ok: true, data: {} }), noTools);
    await expect(a.execute({ goal: '  ' }, ctx)).rejects.toThrow('goal');
  });
  it('LLM failure surfaces', async () => {
    const a = new PlannerAction(fakeStructured({ ok: false, error: 'x' }), noTools);
    await expect(a.execute({ goal: 'g' }, ctx)).rejects.toThrow('plan 失败');
  });
});

describe('RouterAction', () => {
  it('returns branch matching a route', async () => {
    const a = new RouterAction(fakeStructured({ ok: true, data: { route: 'refund', confidence: 0.9, reason: 'r' } }));
    const r = await a.execute({ input: '我要退款', routes: [{ name: 'refund' }, { name: 'shipping' }] }, ctx);
    expect(r.outputs.branch).toBe('refund');
    expect(r.outputs.route).toBe('refund');
    expect(r.outputs.confidence).toBe(0.9);
  });
  it('normalizes out-of-list route via inclusion', async () => {
    const a = new RouterAction(fakeStructured({ ok: true, data: { route: 'refund_request', confidence: 0.6, reason: 'r' } }));
    const r = await a.execute({ input: 'x', routes: ['refund', 'other'] }, ctx);
    expect(r.outputs.branch).toBe('refund');
  });
  it('accepts string routes', async () => {
    const a = new RouterAction(fakeStructured({ ok: true, data: { route: 'a', confidence: 1, reason: 'r' } }));
    const r = await a.execute({ input: 'x', routes: ['a', 'b'] }, ctx);
    expect(r.outputs.branch).toBe('a');
  });
  it('empty routes throws', async () => {
    const a = new RouterAction(fakeStructured({ ok: true, data: {} }));
    await expect(a.execute({ input: 'x', routes: [] }, ctx)).rejects.toThrow('routes');
  });
});

describe('ReflectAction', () => {
  it('returns critique + revised when changed', async () => {
    const a = new ReflectAction(fakeStructured({ ok: true, data: { critique: '太啰嗦', changed: true, revised: '精简版', issues: ['冗长'] } }));
    const r = await a.execute({ content: '一大段原文' }, ctx);
    expect(r.outputs.changed).toBe(true);
    expect(r.outputs.revised).toBe('精简版');
    expect(r.outputs.issues).toContain('冗长');
    expect(r.summary).toContain('修订');
  });
  it('reports no-change cleanly', async () => {
    const a = new ReflectAction(fakeStructured({ ok: true, data: { critique: '已经很好', changed: false, revised: '原文', issues: [] } }));
    const r = await a.execute({ content: '原文' }, ctx);
    expect(r.outputs.changed).toBe(false);
    expect(r.summary).toContain('无需修改');
  });
  it('empty content throws', async () => {
    const a = new ReflectAction(fakeStructured({ ok: true, data: {} }));
    await expect(a.execute({ content: '' }, ctx)).rejects.toThrow('content');
  });
});
