import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LinkFoxImageProvider } from './linkfox.provider';
import type { GenerateRequest } from './image-provider.interface';

const req = (overrides: Partial<GenerateRequest> = {}): GenerateRequest => ({ jobId: 'job', featureCode: 'v03_compose_scene', inputs: { sourceImageUrls: ['https://assets.example/product.png'], prompt: 'A verified ceramic cup', count: 2 }, ...overrides });
const reply = (data: unknown, code = 200) => new Response(JSON.stringify({ code, data }));
const done = { status: 3, resultList: [{ status: 1, url: 'https://cdn.example/result.png', width: 1024, height: 1024, format: 'PNG' }] };

describe('LinkFox official async contract', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('LINKFOX_API_KEY', 'test-secret'); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('preserves int64 ID, persists before polling, waits 10 seconds, maps only documented fields', async () => {
    const request = vi.fn().mockResolvedValueOnce(reply({ id: '9223372036854775807' })).mockResolvedValueOnce(reply({ status: 2 })).mockResolvedValueOnce(reply(done));
    const submitted = vi.fn().mockResolvedValue(undefined);
    const provider = new LinkFoxImageProvider({ request } as any);
    const operation = provider.generate(req({ onSubmitted: submitted }));
    await vi.advanceTimersByTimeAsync(0);
    expect(submitted).toHaveBeenCalledWith('9223372036854775807', 'linkfox');
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10001);
    const result = await operation;
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ imageList: ['https://assets.example/product.png'], sellerPoint: 'A verified ceramic cup', sceneTypeNum: 2, autoResize: false });
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ id: '9223372036854775807' });
    expect(result.outputs[0].metadata).toMatchObject({ providerTaskId: '9223372036854775807', temporarySource: true });
  });

  it('reconciles an existing provider handle without another generation POST', async () => {
    const request = vi.fn().mockResolvedValue(reply(done));
    const operation = new LinkFoxImageProvider({ request } as any).generate(req({ providerTaskId: '123' }));
    await vi.advanceTimersByTimeAsync(10_000);
    await operation;
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('https://ai-api.linkfox.com/image/v2/make/info');
  });

  it('fails before submission without credentials or with unsupported features', async () => {
    const request = vi.fn();
    const provider = new LinkFoxImageProvider({ request } as any);
    vi.stubEnv('LINKFOX_API_KEY', '');
    await expect(provider.generate(req())).rejects.toThrow('尚未配置');
    vi.stubEnv('LINKFOX_API_KEY', 'test');
    await expect(provider.generate(req({ featureCode: 'v12_video_5s' }))).rejects.toThrow('仅支持');
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects unsafe numeric int64 identifiers instead of rounding them', async () => {
    const request = vi.fn().mockResolvedValue(reply({ id: 9223372036854775807 }));
    await expect(new LinkFoxImageProvider({ request } as any).generate(req())).rejects.toThrow('ID 无效');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('bounds polling and never resubmits a timed out vendor task', async () => {
    vi.stubEnv('LINKFOX_POLL_TIMEOUT_MS', '20000');
    const request = vi.fn().mockImplementation(async () => reply({ status: 2 }));
    const result = new LinkFoxImageProvider({ request } as any).generate(req({ providerTaskId: '123' })).catch((error) => error);
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await result).message).toContain('任务 ID 已保留');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('reports failed/empty tasks and cancels during poll delay', async () => {
    const request = vi.fn().mockResolvedValue(reply({ status: 4 }));
    const provider = new LinkFoxImageProvider({ request } as any);
    const failure = provider.generate(req({ providerTaskId: '123' })).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await failure).message).toContain('生成失败');
    const ctrl = new AbortController();
    const canceled = provider.generate(req({ providerTaskId: '123', signal: ctrl.signal })).catch((e) => e);
    ctrl.abort();
    expect((await canceled).name).toBe('AbortError');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
