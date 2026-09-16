import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DashScopeImageProvider } from './dashscope.provider';
import type { GenerateRequest } from './image-provider.interface';

/**
 * Pure-unit: global fetch is stubbed, no network. Verifies the async submit→poll
 * flow, endpoint routing (t2i vs imageedit vs video), and result parsing.
 */

function stubFetch(opts: { taskStatus?: string; results?: any[]; videoUrl?: string } = {}) {
  const calls: Array<{ url: string; init: any }> = [];
  const fn = vi.fn(async (url: any, init?: any) => {
    const u = String(url);
    calls.push({ url: u, init });
    let json: any;
    if (u.includes('/tasks/')) {
      json = {
        output: {
          task_status: opts.taskStatus ?? 'SUCCEEDED',
          results: opts.results ?? [{ url: 'https://oss.example/result.png' }],
          ...(opts.videoUrl ? { video_url: opts.videoUrl } : {}),
        },
      };
    } else {
      json = { output: { task_id: 'task-123', task_status: 'PENDING' } };
    }
    return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls };
}

function req(featureCode: any, inputs: any = {}): GenerateRequest {
  return { jobId: 'j1', featureCode, inputs };
}

describe('DashScopeImageProvider', () => {
  beforeEach(() => {
    vi.stubEnv('DASHSCOPE_API_KEY', 'sk-test');
    vi.stubEnv('QWEN_API_KEY', '');
    vi.stubEnv('DASHSCOPE_BASE_URL', '');
    vi.stubEnv('WANX_T2I_MODEL', '');
    vi.stubEnv('WANX_EDIT_MODEL', '');
    vi.stubEnv('WANX_BG_MODEL', '');
    vi.stubEnv('WANX_T2V_MODEL', '');
    vi.stubEnv('WANX_I2V_MODEL', '');
    vi.stubEnv('WANX_POLL_MS', '1500');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('throws when no API key', async () => {
    vi.stubEnv('DASHSCOPE_API_KEY', '');
    const p = new DashScopeImageProvider();
    await expect(p.generate(req('v11_text_to_image', { prompt: 'a mug' }))).rejects.toThrow(/DASHSCOPE_API_KEY/);
  });

  it('text2image (no source) hits text2image endpoint and returns the result url', async () => {
    const { calls } = stubFetch();
    const p = new DashScopeImageProvider();
    const r = await p.generate(req('v11_text_to_image', { prompt: 'a red mug' }));
    const submit = calls.find((c) => !c.url.includes('/tasks/'))!;
    expect(submit.url).toContain('/text2image/image-synthesis');
    expect(JSON.parse(submit.init.body).model).toBe('wanx2.1-t2i-plus');
    expect(r.outputs[0].url).toBe('https://oss.example/result.png');
    expect(r.outputs[0].mimeType).toBe('image/png');
  });

  it('with a source image routes to the imageedit endpoint with description_edit', async () => {
    const { calls } = stubFetch();
    const p = new DashScopeImageProvider();
    await p.generate(req('v04_product_swap', { prompt: 'swap', sourceImageUrls: ['https://x/in.png'] }));
    const submit = calls.find((c) => !c.url.includes('/tasks/'))!;
    expect(submit.url).toContain('/image2image/image-synthesis');
    const body = JSON.parse(submit.init.body);
    expect(body.model).toBe('wanx2.1-imageedit');
    expect(body.input.function).toBe('description_edit');
    expect(body.input.base_image_url).toBe('https://x/in.png');
  });

  it('v08 inpaint with a mask uses description_edit_with_mask', async () => {
    const { calls } = stubFetch();
    const p = new DashScopeImageProvider();
    await p.generate(req('v08_inpaint', { prompt: 'fix', sourceImageUrls: ['https://x/in.png'], extras: { maskUrl: 'https://x/mask.png' } }));
    const body = JSON.parse(calls.find((c) => !c.url.includes('/tasks/'))!.init.body);
    expect(body.input.function).toBe('description_edit_with_mask');
    expect(body.input.mask_image_url).toBe('https://x/mask.png');
  });

  it('video feature hits video-synthesis and returns mp4', async () => {
    const { calls } = stubFetch({ videoUrl: 'https://oss.example/clip.mp4' });
    const p = new DashScopeImageProvider();
    const r = await p.generate(req('v12_video_5s', { prompt: 'spin' }));
    expect(calls.find((c) => !c.url.includes('/tasks/'))!.url).toContain('/video-generation/video-synthesis');
    expect(r.outputs[0].mimeType).toBe('video/mp4');
    expect(r.outputs[0].url).toBe('https://oss.example/clip.mp4');
  });

  it('i2v: video with a source image switches to the i2v model + img_url', async () => {
    const { calls } = stubFetch({ videoUrl: 'https://oss.example/clip.mp4' });
    const p = new DashScopeImageProvider();
    await p.generate(req('v12_video_5s', { prompt: 'spin', sourceImageUrls: ['https://x/frame.png'] }));
    const body = JSON.parse(calls.find((c) => !c.url.includes('/tasks/'))!.init.body);
    expect(body.model).toBe('wanx2.1-i2v-turbo');
    expect(body.input.img_url).toBe('https://x/frame.png');
  });

  it('throws on FAILED task status', async () => {
    stubFetch({ taskStatus: 'FAILED' });
    const p = new DashScopeImageProvider();
    await expect(p.generate(req('v11_text_to_image', { prompt: 'x' }))).rejects.toThrow(/任务失败/);
  });

  it('declares all 15 feature codes', () => {
    const p = new DashScopeImageProvider();
    expect(p.capabilities.features).toHaveLength(15);
    expect(p.capabilities.features).toContain('v12_video_15s');
  });
});
