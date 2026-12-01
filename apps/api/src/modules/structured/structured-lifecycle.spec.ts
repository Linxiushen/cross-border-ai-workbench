import { describe, expect, it, vi } from 'vitest';
import { StructuredOutputService } from './structured-output.service';

const input = { system: 'Return a result', user: 'test', schema: { type: 'object' as const, properties: { ok: { type: 'boolean' } }, required: ['ok'] } };
const valid = { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'respond_with_structured_output', input: { ok: true } }], usage: {} };
function fixture(create: ReturnType<typeof vi.fn>) {
  const service = new StructuredOutputService();
  (service as any).client = { messages: { create } };
  return service;
}

describe('structured output cancellation and retry boundary', () => {
  it.each(['max_tokens', 'pause_turn', 'refusal', null])('rejects a valid-looking decision with incomplete stop reason %s', async (reason) => {
    const create = vi.fn().mockResolvedValue({ ...valid, stop_reason: reason });
    expect(await fixture(create).complete({ ...input, maxRetries: 0 })).toMatchObject({ ok: false, tries: 1 });
  });

  it('keeps compatibility with a complete end_turn containing a single structured tool', async () => {
    const create = vi.fn().mockResolvedValue({ ...valid, stop_reason: 'end_turn' });
    expect(await fixture(create).complete(input)).toMatchObject({ ok: true, tries: 1 });
  });

  it('rejects an ambiguous workflow decision even if the first requested action is valid', async () => {
    const create = vi.fn().mockResolvedValue({ ...valid, content: [...valid.content, ...valid.content] });
    expect(await fixture(create).complete({ ...input, maxRetries: 0 })).toMatchObject({ ok: false, tries: 1 });
  });

  it.each([401, 403, 404])('ends immediately on deterministic upstream HTTP %i', async (status) => {
    const create = vi.fn().mockRejectedValue(Object.assign(new Error('private provider message'), { status }));
    const service = fixture(create);
    const result = await service.complete({ ...input, maxRetries: 3 });
    expect(create).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: false, tries: 1, error: `structured provider request failed (HTTP ${status})` });
    expect(service.getStats().failed).toBe(1);
  });

  it('does not start an SDK call when the parent attempt already expired', async () => {
    const controller = new AbortController(); controller.abort(new Error('attempt expired'));
    const create = vi.fn().mockResolvedValue(valid);
    await expect(fixture(create).complete({ ...input, signal: controller.signal } as any)).rejects.toThrow('attempt expired');
    expect(create).not.toHaveBeenCalled();
  });

  it('forwards cancellation to SDK I/O and stops awaiting a noncooperative transport', async () => {
    const controller = new AbortController();
    const create = vi.fn((_body: any, _options: any) => new Promise(() => {}));
    const result = fixture(create).complete({ ...input, signal: controller.signal } as any);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    controller.abort(new Error('attempt expired'));
    await expect(result).rejects.toThrow('attempt expired');
    expect(create.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('does not retry after cancellation arrives with an invalid result', async () => {
    const controller = new AbortController();
    const create = vi.fn().mockImplementation(async () => { controller.abort(new Error('stopped')); return { content: [], usage: {} }; });
    await expect(fixture(create).complete({ ...input, maxRetries: 3, signal: controller.signal } as any)).rejects.toThrow('stopped');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('still retries an ordinary provider failure, without leaking provider error text', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('secret-provider-response')).mockResolvedValue(valid);
    const service = fixture(create);
    const warn = vi.spyOn((service as any).logger, 'warn').mockImplementation(() => {});
    expect(await service.complete(input)).toMatchObject({ ok: true, tries: 2 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-provider-response');
  });

  it('normalizes nonfinite retry input to a bounded number of real attempts', async () => {
    const create = vi.fn().mockResolvedValue(valid);
    expect(await fixture(create).complete({ ...input, maxRetries: NaN })).toMatchObject({ ok: true, tries: 1 });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
