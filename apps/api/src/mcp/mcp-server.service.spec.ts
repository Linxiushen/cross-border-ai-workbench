import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServerService } from './mcp-server.service';

const context = { tenantId: 'tenant-a', userId: 'user-a', tokenId: 'token-a', scopes: ['mcp:invoke'] };
function fixture(name = 'spawn_subagent') {
  const tool = { definition: { name, input_schema: {} }, execute: vi.fn(async (_input: any, ctx: any) => {
    await ctx.assertRunActive?.();
    return { output: { verified: true } };
  }) };
  const registry = { list: () => [tool.definition], has: (name: string) => name === tool.definition.name, get: () => tool };
  const prisma = {
    conversation: { create: vi.fn(async () => ({ id: 'actual-conversation' })) },
    mcpServerSession: { findFirst: vi.fn(async () => ({ id: 'session-a' })), update: vi.fn() },
  };
  const runs = {
    acquire: vi.fn(async (scope) => ({ ...scope, agentRunId: 'run-a', ownerId: 'owner-a' })),
    withFence: vi.fn(async (_handle, callback) => callback({})),
    renew: vi.fn(async () => {}), finish: vi.fn(async () => {}),
  };
  const trace = { openRun: vi.fn(async () => null), recordToolStart: vi.fn(), recordToolEnd: vi.fn(), closeRun: vi.fn() };
  return { tool, prisma, runs, service: new McpServerService(registry as any, prisma as any, trace as any, runs as any) };
}
afterEach(() => vi.useRealTimers());

describe('Standalone MCP Agent execution', () => {
  it.each(['spawn_subagent', 'multi_agent_panel'])('preserves %s with a real hidden conversation and live execution scope', async (name) => {
    const { tool, prisma, runs, service } = fixture(name);
    await expect(service.invoke(context, { tool: name, args: {} })).resolves.toMatchObject({ output: { verified: true }, sessionId: 'session-a' });
    expect(prisma.conversation.create).toHaveBeenCalledWith({ data: { tenantId: context.tenantId, userId: context.userId, title: `MCP: ${name}`, archived: true } });
    expect(tool.execute.mock.calls[0][1]).toMatchObject({ conversationId: 'actual-conversation', agentRunId: 'run-a', assertRunActive: expect.any(Function), signal: expect.any(AbortSignal) });
    expect(runs.finish).toHaveBeenCalledWith(expect.objectContaining({ agentRunId: 'run-a' }), 'succeeded');
  });
  it('retains the existing direct single-tool workflow', async () => {
    const { tool, prisma, runs, service } = fixture('product_research');
    await service.invoke(context, { tool: 'product_research', args: {} });
    expect(prisma.conversation.create).not.toHaveBeenCalled();
    expect(runs.acquire).not.toHaveBeenCalled();
    expect(tool.execute.mock.calls[0][1]).toMatchObject({ conversationId: 'session-a' });
  });
  it('does not invoke a child when its execution store is unavailable', async () => {
    const { tool, runs, service } = fixture();
    runs.withFence.mockRejectedValue(new Error('agent_run_not_active'));
    await expect(service.invoke(context, { tool: 'spawn_subagent', args: {} })).rejects.toThrow('agent_run_not_active');
    expect(tool.execute).not.toHaveBeenCalled();
    expect(runs.finish).toHaveBeenCalledWith(expect.any(Object), 'failed');
  });
  it('aborts a long child on heartbeat failure and refuses to publish or cache its late result', async () => {
    vi.useFakeTimers();
    const { tool, runs, service } = fixture();
    let release!: () => void;
    tool.execute.mockImplementation(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { output: { verified: true } }; });
    runs.renew.mockRejectedValue(new Error('database unavailable'));
    const pending = service.invoke(context, { tool: 'spawn_subagent', args: {}, idempotencyKey: 'same-call' });
    const rejection = expect(pending).rejects.toThrow('agent_run_state_unavailable');
    await vi.advanceTimersByTimeAsync(10_001);
    expect(tool.execute.mock.calls[0][1].signal.aborted).toBe(true);
    release();
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
    expect(runs.finish).toHaveBeenCalledWith(expect.any(Object), 'failed');
  });
  it('does not create a new Agent run when returning a completed cached invocation', async () => {
    const { tool, runs, service } = fixture();
    const body = { tool: 'spawn_subagent', args: {}, idempotencyKey: 'completed-call' };
    await service.invoke(context, body);
    await expect(service.invoke(context, body)).resolves.toMatchObject({ idempotent: true });
    expect(tool.execute).toHaveBeenCalledOnce();
    expect(runs.acquire).toHaveBeenCalledOnce();
  });
});
