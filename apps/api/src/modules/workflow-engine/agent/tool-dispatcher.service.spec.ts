import { expect, it, vi } from 'vitest';
import { ToolDispatcherService } from './tool-dispatcher.service';

it('passes generated strings literally and gives the selected tool only its own input data', async () => {
  const execute = vi.fn().mockResolvedValue({ outputs: { ok: true }, creditsCharged: 4 });
  const service = new ToolDispatcherService({ get: () => ({ get: () => ({ execute }) }) } as any);
  const signal = new AbortController().signal;
  const ctx = {
    tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream: { previous: { privateNote: 'private' } },
    runInputs: { draft: 'unshared draft' }, modelConnectionId: 'connection', modelId: 'chosen', signal,
    node: { id: 'n', type: 'agent_loop' as const, params: { internal: 'authored instructions' } },
  };
  const input = { query: '{{previous.privateNote}}' };
  await expect(service.dispatch('knowledge_search', input, ctx)).resolves.toMatchObject({ creditsCharged: 4 });
  expect(execute).toHaveBeenCalledWith(input, expect.objectContaining({
    tenantId: 't', userId: 'u', upstream: {}, runInputs: {}, node: undefined, modelConnectionId: 'connection', modelId: 'chosen', signal,
  }));
});
