import { describe, it, expect } from 'vitest';
import { AgentConverseAction } from './converse.action';
import { ActionContext } from '../types';

const ctx: ActionContext = { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream: {}, runInputs: {} };

function fakeStructured(result: { ok: true; data: any } | { ok: false; error: string }) {
  const calls: any[] = [];
  return {
    calls,
    completeZod: async (input: any) => { calls.push(input); return { ...result, tries: 1 } as any; },
  } as any;
}

describe('AgentConverseAction', () => {
  it('returns assistant reply', async () => {
    const s = fakeStructured({ ok: true, data: { reply: '建议先做 A/B 测试' } });
    const a = new AgentConverseAction(s);
    const r = await a.execute({ message: '怎么提升转化率?' }, ctx);
    expect(r.outputs.reply).toBe('建议先做 A/B 测试');
    expect(r.outputs.text).toBe('建议先做 A/B 测试'); // text 别名
  });

  it('folds history into the prompt', async () => {
    const s = fakeStructured({ ok: true, data: { reply: 'ok' } });
    const a = new AgentConverseAction(s);
    await a.execute({
      message: '那预算呢?',
      history: [{ role: 'user', content: '帮我做选品' }, { role: 'assistant', content: '好的,先看类目' }],
    }, ctx);
    const user = s.calls[0].user as string;
    expect(user).toContain('用户: 帮我做选品');
    expect(user).toContain('助手: 好的,先看类目');
    expect(user).toContain('用户: 那预算呢?');
  });

  it('uses custom system prompt', async () => {
    const s = fakeStructured({ ok: true, data: { reply: 'x' } });
    const a = new AgentConverseAction(s);
    await a.execute({ message: 'hi', system: '你是选品专家' }, ctx);
    expect(s.calls[0].system).toBe('你是选品专家');
  });

  it('empty message throws', async () => {
    const a = new AgentConverseAction(fakeStructured({ ok: true, data: {} }));
    await expect(a.execute({ message: '   ' }, ctx)).rejects.toThrow('message');
  });

  it('LLM failure surfaces', async () => {
    const a = new AgentConverseAction(fakeStructured({ ok: false, error: 'no key' }));
    await expect(a.execute({ message: 'hi' }, ctx)).rejects.toThrow('agent_converse 失败');
  });
});
