import { describe, it, expect } from 'vitest';
import {
  LlmClassifyAction, LlmExtractAction, LlmScoreAction, LlmGenerateAction, CriticAction, SummarizeAction,
} from './llm.action';
import { ActionContext } from '../types';

const ctx: ActionContext = { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream: {}, runInputs: {} };

/** 假的 StructuredOutputService：返回预设结果(成功或失败),并记录最近一次调用 */
function fakeStructured(result: { ok: true; data: any } | { ok: false; error: string }) {
  const calls: any[] = [];
  return {
    calls,
    completeZod: async (input: any) => { calls.push(input); return result as any; },
  } as any;
}

describe('LlmClassifyAction', () => {
  it('returns category in list', async () => {
    const a = new LlmClassifyAction(fakeStructured({ ok: true, data: { category: '负面', confidence: 0.88, reason: 'r' } }));
    const r = await a.execute({ text: '太差了', categories: ['正面', '负面', '中性'] }, ctx);
    expect(r.outputs.category).toBe('负面');
    expect(r.outputs.confidence).toBe(0.88);
  });
  it('normalizes out-of-list category to closest', async () => {
    const a = new LlmClassifyAction(fakeStructured({ ok: true, data: { category: '非常负面', confidence: 0.7, reason: 'r' } }));
    const r = await a.execute({ text: 'x', categories: ['正面', '负面'] }, ctx);
    expect(r.outputs.category).toBe('负面'); // '非常负面' 包含 '负面'
  });
  it('empty categories throws', async () => {
    const a = new LlmClassifyAction(fakeStructured({ ok: true, data: {} }));
    await expect(a.execute({ text: 'x', categories: [] }, ctx)).rejects.toThrow('categories');
  });
  it('LLM failure surfaces as error', async () => {
    const a = new LlmClassifyAction(fakeStructured({ ok: false, error: 'no key' }));
    await expect(a.execute({ text: 'x', categories: ['a'] }, ctx)).rejects.toThrow('llm_classify');
  });
});

describe('LlmExtractAction', () => {
  it('returns extracted fields + spreads them', async () => {
    const a = new LlmExtractAction(fakeStructured({ ok: true, data: { brand: 'Acme', price: '9.9' } }));
    const r = await a.execute({ text: 'Acme $9.9', fields: [{ name: 'brand' }, { name: 'price' }] }, ctx);
    expect(r.outputs.fields).toEqual({ brand: 'Acme', price: '9.9' });
    expect(r.outputs.brand).toBe('Acme');
  });
  it('empty fields throws', async () => {
    const a = new LlmExtractAction(fakeStructured({ ok: true, data: {} }));
    await expect(a.execute({ text: 'x', fields: [] }, ctx)).rejects.toThrow('fields');
  });
});

describe('LlmScoreAction', () => {
  it('returns score + reason', async () => {
    const a = new LlmScoreAction(fakeStructured({ ok: true, data: { score: 0.75, reason: 'ok' } }));
    const r = await a.execute({ text: 'x', rubric: 'quality' }, ctx);
    expect(r.outputs.score).toBe(0.75);
  });
});

describe('LlmGenerateAction', () => {
  it('returns text', async () => {
    const a = new LlmGenerateAction(fakeStructured({ ok: true, data: { text: 'hello world' } }));
    const r = await a.execute({ prompt: 'say hi' }, ctx);
    expect(r.outputs.text).toBe('hello world');
  });
});

describe('CriticAction', () => {
  it('pass when score >= threshold', async () => {
    const a = new CriticAction(fakeStructured({ ok: true, data: { score: 8, issues: [] } }));
    const r = await a.execute({ content: 'good copy' }, ctx);
    expect(r.outputs.pass).toBe(true);
    expect(r.outputs.branch).toBe('pass');
  });
  it('fail below threshold + carries issues', async () => {
    const a = new CriticAction(fakeStructured({ ok: true, data: { score: 4, issues: ['夸大宣传', '缺少卖点'] } }));
    const r = await a.execute({ content: 'bad', passThreshold: 7 }, ctx);
    expect(r.outputs.pass).toBe(false);
    expect(r.outputs.branch).toBe('fail');
    expect(r.outputs.issues).toContain('夸大宣传');
  });
});

describe('SummarizeAction', () => {
  it('returns summary', async () => {
    const a = new SummarizeAction(fakeStructured({ ok: true, data: { summary: '要点一二三' } }));
    const r = await a.execute({ text: '很长的原文…', maxWords: 50 }, ctx);
    expect(r.outputs.summary).toBe('要点一二三');
  });
});
