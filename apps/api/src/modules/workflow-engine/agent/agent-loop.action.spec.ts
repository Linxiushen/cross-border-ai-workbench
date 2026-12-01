import { describe, it, expect } from 'vitest';
import { AgentLoopAction } from './agent-loop.action';
import { ActionContext } from '../types';
import { ActionLike } from './tool-catalog';

const ctx: ActionContext = { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream: {}, runInputs: {} };

const TOOLS: ActionLike[] = [
  { type: 'knowledge_search', description: 'RAG 检索', paramsSchema: { query: { type: 'string', required: true } } },
  { type: 'llm_score', description: '打分', paramsSchema: { text: { type: 'string', required: true }, rubric: { type: 'string', required: true } } },
];

/** 脚本化的 StructuredOutputService:按顺序吐 completeZod 结果,记录每次调用 */
function fakeStructured(script: Array<{ ok: true; data: any } | { ok: false; error: string }>) {
  const calls: any[] = [];
  let i = 0;
  return {
    calls,
    completeZod: async (input: any) => {
      calls.push(input);
      const item = script[i] ?? { ok: false, error: 'script exhausted' };
      i++;
      return { ...item, tries: 1 } as any;
    },
  } as any;
}

/** 假 dispatcher:实现 catalog 源 + dispatch(按 handler 表) */
function fakeDispatcher(handlers: Record<string, (input: any) => { outputs: any; summary?: string } | Promise<{ outputs: any; summary?: string }>>) {
  const byType = new Map(TOOLS.map((a) => [a.type, a]));
  const dispatched: Array<{ name: string; input: any }> = [];
  return {
    dispatched,
    get: (t: string) => byType.get(t),
    list: () => TOOLS,
    dispatch: async (name: string, input: any) => {
      dispatched.push({ name, input });
      const h = handlers[name];
      if (!h) throw new Error(`no handler for ${name}`);
      return h(input);
    },
  } as any;
}

describe('AgentLoopAction', () => {
  it('uses a tool then finishes (happy path)', async () => {
    const structured = fakeStructured([
      { ok: true, data: { thought: '先查知识库', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"usb hub 选品"}' } },
      { ok: true, data: { thought: '信息够了', action: 'finish', answer: '推荐 A、B、C 三款' } },
    ]);
    const dispatcher = fakeDispatcher({
      knowledge_search: () => ({ outputs: { hits: ['doc1', 'doc2'] }, summary: '命中 2 条' }),
    });
    const a = new AgentLoopAction(structured, dispatcher);
    const r = await a.execute({ goal: '帮我选品', tools: ['knowledge_search'] }, ctx);

    expect(r.outputs.stopReason).toBe('final');
    expect(r.outputs.answer).toBe('推荐 A、B、C 三款');
    expect(r.outputs.toolsUsed).toEqual(['knowledge_search']);
    expect(dispatcher.dispatched).toEqual([{ name: 'knowledge_search', input: { query: 'usb hub 选品' } }]);
    // 含 finish 步 → 2 步
    expect(r.outputs.stepCount).toBe(2);
  });

  it('recovers from an unknown tool name', async () => {
    const structured = fakeStructured([
      { ok: true, data: { thought: '试个工具', action: 'use_tool', tool: 'made_up_tool', tool_input_json: '{}' } },
      { ok: true, data: { thought: '改用合法工具', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"x"}' } },
      { ok: true, data: { thought: '完成', action: 'finish', answer: 'done' } },
    ]);
    const dispatcher = fakeDispatcher({ knowledge_search: () => ({ outputs: { ok: 1 } }) });
    const a = new AgentLoopAction(structured, dispatcher);
    const r = await a.execute({ goal: 'g', tools: ['knowledge_search'] }, ctx);

    expect(r.outputs.answer).toBe('done');
    const steps = r.outputs.steps;
    expect(steps[0].error).toBe(true); // unknown tool recorded as error
    expect(steps[0].observation).toContain('不在可用清单');
    // 未知工具不会真正 dispatch
    expect(dispatcher.dispatched.map((d: any) => d.name)).toEqual(['knowledge_search']);
  });

  it('flags missing required params without dispatching', async () => {
    const structured = fakeStructured([
      { ok: true, data: { thought: '打分', action: 'use_tool', tool: 'llm_score', tool_input_json: '{"text":"only text"}' } },
      { ok: true, data: { thought: '算了', action: 'finish', answer: 'fin' } },
    ]);
    const dispatcher = fakeDispatcher({ llm_score: () => ({ outputs: {} }) });
    const a = new AgentLoopAction(structured, dispatcher);
    const r = await a.execute({ goal: 'g', tools: ['llm_score'] }, ctx);
    expect(r.outputs.steps[0].error).toBe(true);
    expect(r.outputs.steps[0].observation).toContain('缺少必填参数');
    expect(r.outputs.steps[0].observation).toContain('rubric');
    expect(dispatcher.dispatched).toEqual([]);
  });

  it('captures a thrown tool error as an observation and keeps going', async () => {
    const structured = fakeStructured([
      { ok: true, data: { thought: '查', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"x"}' } },
      { ok: true, data: { thought: '换个答案', action: 'finish', answer: 'recovered' } },
    ]);
    const dispatcher = fakeDispatcher({
      knowledge_search: () => { throw new Error('上游 500'); },
    });
    const a = new AgentLoopAction(structured, dispatcher);
    const r = await a.execute({ goal: 'g', tools: ['knowledge_search'] }, ctx);
    expect(r.outputs.steps[0].error).toBe(true);
    expect(r.outputs.steps[0].observation).toContain('上游 500');
    expect(r.outputs.answer).toBe('recovered');
  });

  it('force-finishes when step budget is exhausted', async () => {
    const structured = fakeStructured([
      { ok: true, data: { thought: 's1', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"a"}' } },
      { ok: true, data: { thought: 's2', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"b"}' } },
      // force-finish call:
      { ok: true, data: { answer: '基于已查到的信息给出结论' } },
    ]);
    const dispatcher = fakeDispatcher({ knowledge_search: () => ({ outputs: { n: 1 } }) });
    const a = new AgentLoopAction(structured, dispatcher);
    const r = await a.execute({ goal: 'g', tools: ['knowledge_search'], maxSteps: 2 }, ctx);

    expect(r.outputs.stopReason).toBe('max_steps');
    expect(r.outputs.answer).toBe('基于已查到的信息给出结论');
    // 3 次 LLM 调用:2 步 + 1 强制收尾
    expect(structured.calls.length).toBe(3);
    expect(structured.calls[2].reasonTag).toBe('wf_agent_loop_finish');
  });

  it('throws when goal is empty', async () => {
    const a = new AgentLoopAction(fakeStructured([]), fakeDispatcher({}));
    await expect(a.execute({ goal: '' }, ctx)).rejects.toThrow('goal');
  });
  it('reports only actually dispatched tools and forwards their recorded credits', async () => {
    const structured = fakeStructured([
      { ok: true, data: { thought: 'unknown', action: 'use_tool', tool: 'unlisted' } },
      { ok: true, data: { thought: 'search', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"x"}' } },
      { ok: true, data: { thought: 'done', action: 'finish', answer: 'done' } },
    ]);
    const action = new AgentLoopAction(structured, fakeDispatcher({ knowledge_search: () => ({ outputs: {}, creditsCharged: 3 }) }));
    const result = await action.execute({ goal: 'g' }, { ...ctx, emit: () => { throw new Error('telemetry offline'); } });
    expect(result.outputs.toolsUsed).toEqual(['knowledge_search']);
    expect(result.creditsCharged).toBe(3);
    expect(result.outputs.stepCount).toBe(3);
  });
  it.each(['{"query":"x","connectionId":"other"}', '{"query":"x","tenantId":"other"}', '[{"query":"x"}]', 'not JSON'])(
    'keeps unauthorized routes and invalid arguments from reaching tools (%s)', async (args) => {
      const structured = fakeStructured([
        { ok: true, data: { thought: 'search', action: 'use_tool', tool: 'knowledge_search', tool_input_json: args } },
        { ok: true, data: { thought: 'done', action: 'finish', answer: 'done' } },
      ]);
      const dispatcher = fakeDispatcher({});
      const result = await new AgentLoopAction(structured, dispatcher).execute({ goal: 'g' }, ctx);
      expect(dispatcher.dispatched).toEqual([]);
      expect(result.outputs.toolsUsed).toEqual([]);
      expect(result.outputs.steps[0]).toMatchObject({ toolInput: null, error: true });
    },
  );
  it('rejects malformed tool grants before asking the model for a decision', async () => {
    const model = fakeStructured([]);
    await expect(new AgentLoopAction(model, fakeDispatcher({})).execute({ goal: 'g', tools: 'search' }, ctx)).rejects.toThrow('tools');
    expect(model.calls).toHaveLength(0);
  });

  it('throws when reasoning call fails', async () => {
    const a = new AgentLoopAction(fakeStructured([{ ok: false, error: 'no key' }]), fakeDispatcher({}));
    await expect(a.execute({ goal: 'g', tools: ['knowledge_search'] }, ctx)).rejects.toThrow('推理失败');
  });
});
