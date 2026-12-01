import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentService } from './subagent.service';
import { SpawnSubagentTool } from './spawn-subagent.tool';

const sdk = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = sdk; } }));

const opts = { tenantId: 'tenant-1', userId: 'user-1', parentConversationId: 'conversation-1', agentRunId: 'run-1', assertRunActive: async () => {}, kind: 'researcher' as const, task: 'Find verified evidence' };

describe('Legacy subagent execution fence', () => {
  let tool: any;
  let registry: any;
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('AGENT_RUNTIME', 'mock');
    sdk.create.mockReset();
    tool = { definition: { name: 'product_research' }, execute: vi.fn().mockResolvedValue({ output: { keyword: 'verified', candidate_count: 0 }, provenance: { source: 'real' } }) };
    registry = { get: vi.fn(() => tool), toAnthropicTools: vi.fn(() => [{ name: 'web_search', input_schema: { type: 'object', properties: {} } }]) };
  });
  afterEach(() => vi.unstubAllEnvs());

  it('passes the parent execution identity and cancellation to mock-path tools', async () => {
    const ctrl = new AbortController();
    await new SubagentService(registry, {} as any).spawn({ ...opts, signal: ctrl.signal });
    expect(tool.execute).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ tenantId: opts.tenantId, userId: opts.userId, conversationId: opts.parentConversationId, agentRunId: opts.agentRunId, assertRunActive: opts.assertRunActive, signal: ctrl.signal }));
  });

  it.each([undefined, async () => { throw new Error('agent_run_not_active'); }])('fails closed before invoking any tool when the parent fence is missing or expired', async (assertRunActive) => {
    await expect(new SubagentService(registry, {} as any).spawn({ ...opts, assertRunActive })).rejects.toThrow('agent_run_not_active');
    expect(tool.execute).not.toHaveBeenCalled();
    expect(sdk.create).not.toHaveBeenCalled();
  });

  it('rechecks after the child model finishes before starting its requested tool', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'local-test-key');
    vi.stubEnv('AGENT_RUNTIME', 'anthropic');
    let live = true;
    sdk.create.mockImplementation(async () => {
      live = false;
      return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tool-1', name: 'web_search', input: {} }] };
    });
    await expect(new SubagentService(registry, {} as any).spawn({ ...opts, assertRunActive: async () => { if (!live) throw new Error('agent_run_not_active'); } })).rejects.toThrow('agent_run_not_active');
    expect(tool.execute).not.toHaveBeenCalled();
    expect(sdk.create).toHaveBeenCalledOnce();
  });

  it('refuses approval-required child tools instead of bypassing the main conversation', async () => {
    tool.definition.requiresApproval = true;
    await expect(new SubagentService(registry, {} as any).spawn(opts)).rejects.toThrow('需要用户审批');
    expect(tool.execute).not.toHaveBeenCalled();
  });

  it('inherits the parent signal and fence through spawn_subagent', async () => {
    const subagent = { spawn: vi.fn().mockResolvedValue({ result: 'Verified', toolCallCount: 0, durationMs: 0, model: 'mock' }) };
    const signal = new AbortController().signal;
    await new SpawnSubagentTool(subagent as any).execute({ kind: 'researcher', task: opts.task }, { tenantId: opts.tenantId, userId: opts.userId, conversationId: opts.parentConversationId, agentRunId: opts.agentRunId, assertRunActive: opts.assertRunActive, signal });
    expect(subagent.spawn).toHaveBeenCalledWith({ ...opts, signal });
  });
});
