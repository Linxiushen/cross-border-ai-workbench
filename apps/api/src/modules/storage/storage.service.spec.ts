import { GetObjectCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageService } from './storage.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('object storage readiness', () => {
  it('reads a trusted bucket key through SDK with a streaming size cap', async () => {
    const canceled = vi.fn();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(8)); }, cancel: canceled });
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({ ContentLength: 8, Body: { transformToWebStream: () => stream } } as never);
    const storage = new StorageService(new GatewayHttpService());
    const signal = new AbortController().signal;
    await expect(storage.readObject('upload/tenant/file.pdf', { maxBytes: 4, signal })).rejects.toThrow(/size/);
    expect(send).toHaveBeenCalledWith(expect.any(GetObjectCommand), { abortSignal: signal });
    expect(canceled).toHaveBeenCalledOnce();
  });

  it('checks the configured bucket and forwards the bounded cancellation signal', async () => {
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const service = new StorageService(new GatewayHttpService());
    const signal = new AbortController().signal;
    await service.checkBucket(signal);
    expect(send).toHaveBeenCalledWith(expect.any(HeadBucketCommand), { abortSignal: signal });
    expect((send.mock.calls[0][0] as HeadBucketCommand).input.Bucket).toBe(service.bucket);
  });

  it('does not mistake permission, bucket or network failures for missing optional objects', async () => {
    vi.spyOn(S3Client.prototype, 'send').mockRejectedValue(new Error('AccessDenied') as never);
    const service = new StorageService(new GatewayHttpService());
    await expect(service.headObject('__health_probe__')).resolves.toBeNull();
    await expect(service.checkBucket(new AbortController().signal)).rejects.toThrow('AccessDenied');
  });
});

describe('bounded media mirroring', () => {
  function setup(response: Response) {
    const request = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const storage = new StorageService({ request } as any);
    const put = vi.spyOn(storage, 'putObject').mockResolvedValue({ publicUrl: 'stored', s3Uri: 's3://stored', size: 4 });
    return { request, storage, put };
  }

  it('stops chunked downloads at the byte limit instead of buffering the entire response', async () => {
    let pulled = 0;
    const canceled = vi.fn();
    const response = new Response(new ReadableStream({
      pull(controller) { pulled++; if (pulled <= 10) controller.enqueue(new Uint8Array(4)); else controller.close(); },
      cancel: canceled,
    }, { highWaterMark: 0 }));
    const { storage, put } = setup(response);
    await expect(storage.mirrorFromUrl({ sourceUrl: 'https://cdn.example/image', key: 'media', maxBytes: 6 })).rejects.toThrow(/size|large/i);
    expect(pulled).toBeLessThanOrEqual(2);
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
  });

  it('closes non-success response bodies without exposing signed URL credentials', async () => {
    const canceled = vi.fn();
    const { storage, put } = setup(new Response(new ReadableStream({ cancel: canceled }), { status: 403 }));
    const result = storage.mirrorFromUrl({ sourceUrl: 'https://cdn.example/image?signature=PRIVATE_MARKER', key: 'media' });
    await expect(result).rejects.toThrow(/HTTP 403/);
    await expect(result).rejects.not.toThrow(/PRIVATE_MARKER/);
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
  });

  it('uses public-only DNS-pinned transport and keeps signed query encoding', async () => {
    const { storage, request, put } = setup(new Response('data', { headers: { 'content-type': 'image/png; charset=binary' } }));
    await storage.mirrorFromUrl({ sourceUrl: 'https://cdn.example/image?signature=x%20y&x=%2f', key: 'media' });
    expect(request).toHaveBeenCalledWith('https://cdn.example/image', expect.objectContaining({ publicOnly: true, query: '?signature=x%20y&x=%2f' }));
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ body: Buffer.from('data'), contentType: 'image/png', signal: expect.any(AbortSignal) }));
  });

  it('keeps the upload inside the same deadline and forwards its abort signal to S3', async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValue(new Response('data'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('data')));
    const storage = new StorageService({ request } as any);
    const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation(((_command: any, opts: any) => new Promise((_, reject) => {
      opts?.abortSignal?.addEventListener('abort', () => reject(new Error('upload aborted')), { once: true });
    })) as any);
    const result = storage.mirrorFromUrl({ sourceUrl: 'https://cdn.example/image', key: 'media', timeoutMs: 25 });
    const rejected = expect(result).rejects.toThrow(/abort|time/i);
    await vi.advanceTimersByTimeAsync(25);
    await rejected;
    expect(send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ abortSignal: expect.any(AbortSignal) }));
    expect(vi.getTimerCount()).toBe(0);
  });
});
