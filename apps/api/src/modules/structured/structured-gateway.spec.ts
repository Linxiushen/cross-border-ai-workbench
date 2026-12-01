import { describe, expect, it, vi } from 'vitest';
import { StructuredOutputService } from './structured-output.service';

const schema = { type: 'object' as const, properties: { verdict: { type: 'string' } }, required: ['verdict'] };
const input = { system: 'Judge the input', user: 'test', schema, tenantId: 'tenant-a', connectionId: 'connection-a', modelId: 'chosen-model' };
const target = { id: 'connection-a', modelId: 'chosen-model', protocol: 'openai_chat_completions', baseUrl: 'https://provider.example/v1', capabilities: { toolCalling: true } };
const answer = { text: '', toolCalls: [{ id: 'call', name: 'respond_with_structured_output', arguments: '{"verdict":"pass"}' }], tokensIn: 12, tokensOut: 8, truncated: false };
function setup() {
  const gateway = { resolve: vi.fn().mockResolvedValue(target) };
  const transport = { complete: vi.fn().mockResolvedValue(answer) };
  const router = { record: vi.fn() };
  const service = new StructuredOutputService(router as any, gateway as any, transport as any);
  const legacy = vi.fn().mockRejectedValue(new Error('legacy credentials must never be used'));
  (service as any).client = { messages: { create: legacy } };
  return { service, gateway, transport, router, legacy };
}

describe('explicit tenant model gateway for structured output', () => {
  it('uses the selected tenant connection and real tool-call result with accounting', async () => {
    const { service, gateway, transport, router, legacy } = setup();
    expect(await service.complete(input)).toMatchObject({ ok: true, data: { verdict: 'pass' }, tries: 1 });
    expect(gateway.resolve).toHaveBeenCalledExactlyOnceWith('tenant-a', 'connection-a', 'chosen-model');
    expect(transport.complete.mock.calls[0][0]).toEqual(target);
    expect(transport.complete.mock.calls[0][3]).toMatchObject([{ name: 'respond_with_structured_output', input_schema: schema }]);
    expect(router.record).toHaveBeenCalledWith(expect.objectContaining({ model: 'chosen-model', tenantId: 'tenant-a', inputTokens: 12, outputTokens: 8 }));
    expect(legacy).not.toHaveBeenCalled();
  });

  it('never falls back to global credentials when tenant resolution fails', async () => {
    const { service, gateway, transport, legacy } = setup();
    gateway.resolve.mockRejectedValue(new Error('tenant-b key secret'));
    expect(await service.complete(input)).toMatchObject({ ok: false, tries: 0 });
    expect(transport.complete).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });

  it('requires tenant identity before resolving an explicit connection', async () => {
    const { service, gateway, legacy } = setup();
    expect(await service.complete({ ...input, tenantId: undefined })).toMatchObject({ ok: false, tries: 0 });
    expect(gateway.resolve).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });

  it('rejects explicitly unsupported tool output before provider inference', async () => {
    const { service, gateway, transport } = setup();
    gateway.resolve.mockResolvedValue({ ...target, capabilities: { toolCalling: false } });
    expect(await service.complete(input)).toMatchObject({ ok: false, tries: 0 });
    expect(transport.complete).not.toHaveBeenCalled();
  });

  it.each([
    { ...answer, truncated: true },
    { ...answer, toolCalls: [] },
    { ...answer, toolCalls: [...answer.toolCalls, ...answer.toolCalls] },
    { ...answer, toolCalls: [{ ...answer.toolCalls[0], name: 'unrelated_tool' }] },
    { ...answer, toolCalls: [{ ...answer.toolCalls[0], arguments: '{invalid' }] },
  ])('refuses an invalid or incomplete gateway result', async (result) => {
    const { service, transport, legacy } = setup();
    transport.complete.mockResolvedValue(result);
    expect(await service.complete({ ...input, maxRetries: 0 })).toMatchObject({ ok: false, tries: 1 });
    expect(legacy).not.toHaveBeenCalled();
  });

  it('cancels gateway resolution without starting a later model call', async () => {
    const { service, gateway, transport } = setup();
    const ctrl = new AbortController();
    gateway.resolve.mockImplementation(() => new Promise(() => {}));
    const result = service.complete({ ...input, signal: ctrl.signal });
    ctrl.abort(new Error('workflow canceled'));
    await expect(result).rejects.toThrow('workflow canceled');
    expect(transport.complete).not.toHaveBeenCalled();
  });
});
