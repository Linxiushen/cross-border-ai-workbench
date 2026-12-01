import { describe, expect, it, vi } from 'vitest';
import { workflowModelContext } from './model-context';
import { ActionContext } from './types';
import { AgentLoopAction } from './agent/agent-loop.action';
import { LlmGenerateAction } from './actions/llm.action';
import { KnowledgeSearchAction } from './actions/tool-call.action';
import { WorkflowExecutorService } from './executor.service';

const ctx: ActionContext = { tenantId: 'tenant', userId: 'user', runId: 'run', nodeId: 'node', upstream: {}, runInputs: {}, modelConnectionId: 'default-connection', modelId: 'default-model' };

describe('workflow model routing and cancellation', () => {
  it('inherits the workflow connection and supports a model-only node override', () => {
    expect(workflowModelContext({}, ctx)).toMatchObject({ connectionId: 'default-connection', modelId: 'default-model', tenantId: 'tenant', userId: 'user' });
    expect(workflowModelContext({ modelId: 'node-model' }, ctx)).toMatchObject({ connectionId: 'default-connection', modelId: 'node-model' });
  });

  it('does not carry a different connection’s model into the node override', () => {
    expect(workflowModelContext({ connectionId: 'another-connection' }, ctx)).toMatchObject({ connectionId: 'another-connection', modelId: undefined });
  });

  it.each([{ connectionId: 123 }, { connectionId: '' }, { modelId: 123 }])('rejects malformed node model configuration', (params) => {
    expect(() => workflowModelContext(params, ctx)).toThrow();
  });

  it('passes an explicit node connection and parent deadline to structured output', async () => {
    const signal = new AbortController().signal;
    const completeZod = vi.fn().mockResolvedValue({ ok: true, data: { text: 'generated' } });
    const result = await new LlmGenerateAction({ completeZod } as any).execute({ prompt: 'test', connectionId: 'node-connection', modelId: 'node-model' }, { ...ctx, signal });
    expect(result.outputs.text).toBe('generated');
    expect(completeZod).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'node-connection', modelId: 'node-model', tenantId: 'tenant', userId: 'user', signal }));
  });

  it('passes the inherited model and cancellation to MCP-backed knowledge search', async () => {
    const signal = new AbortController().signal;
    const execute = vi.fn().mockResolvedValue({ output: { hits: [] } });
    const action = new KnowledgeSearchAction({ get: () => ({ execute }) } as any);
    await action.execute({ query: 'test' }, { ...ctx, signal });
    expect(execute).toHaveBeenCalledWith({ query: 'test' }, expect.objectContaining({ modelConnectionId: 'default-connection', modelId: 'default-model', signal, tenantId: 'tenant', userId: 'user' }));
  });

  it('does not start an MCP side effect after the node was canceled', async () => {
    const ctrl = new AbortController(); ctrl.abort(new Error('canceled'));
    const execute = vi.fn();
    await expect(new KnowledgeSearchAction({ get: () => ({ execute }) } as any).execute({}, { ...ctx, signal: ctrl.signal })).rejects.toThrow('canceled');
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not turn a canceled tool call into another Agent reasoning step', async () => {
    const ctrl = new AbortController();
    const completeZod = vi.fn().mockResolvedValue({ ok: true, data: { thought: 'search', action: 'use_tool', tool: 'knowledge_search', tool_input_json: '{"query":"test"}' } });
    const dispatcher = { list: () => [{ type: 'knowledge_search', description: 'search', paramsSchema: {} }], get: () => ({ type: 'knowledge_search', paramsSchema: {} }), dispatch: vi.fn(async (_tool: any, _params: any, child: any) => {
      expect(child.modelConnectionId).toBe('node-connection');
      expect(child.modelId).toBe('node-model');
      ctrl.abort(new Error('canceled during tool')); throw new Error('I/O aborted');
    }) };
    await expect(new AgentLoopAction({ completeZod } as any, dispatcher as any).execute({ goal: 'test', tools: ['knowledge_search'], connectionId: 'node-connection', modelId: 'node-model' }, { ...ctx, signal: ctrl.signal })).rejects.toThrow('canceled during tool');
    expect(completeZod).toHaveBeenCalledTimes(1);
  });

  it('injects the definition route into real executor action contexts', async () => {
    const execute = vi.fn().mockResolvedValue({ outputs: { ok: true } });
    const prisma = { workflowRun: { create: vi.fn().mockResolvedValue({ id: 'run' }), update: vi.fn().mockResolvedValue({}), findUnique: vi.fn().mockResolvedValue({ workflowId: 'workflow' }) }, workflowStepRun: { create: vi.fn().mockResolvedValue({ id: 'step' }), update: vi.fn().mockResolvedValue({}) }, workflow: { update: vi.fn().mockResolvedValue({}) } };
    const executor = new WorkflowExecutorService(prisma as any, { get: () => ({ execute }) } as any, { drainUnconsumed: async () => [] } as any, {} as any, { emit: vi.fn() } as any);
    const result = await executor.runWorkflow({ workflowId: 'workflow', versionId: 'version', tenantId: 'tenant', triggeredBy: 'user', inputs: {}, definition: { modelConnection: { connectionId: 'configured-connection', modelId: 'configured-model' }, nodes: [{ id: 'node', type: 'llm_generate', params: { prompt: 'test' } }], edges: [] } });
    expect(result.status).toBe('succeeded');
    expect(execute.mock.calls[0][1]).toMatchObject({ modelConnectionId: 'configured-connection', modelId: 'configured-model' });
  });
});
