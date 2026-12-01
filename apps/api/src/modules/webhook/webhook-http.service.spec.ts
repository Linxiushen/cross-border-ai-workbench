import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebhookHttpService } from './webhook-http.service';
import { WebhookService } from './webhook.service';
import { DeliveryService, verifyNeptuneSignature } from './delivery.service';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('bounded public webhook delivery', () => {
  it('uses DNS-pinned public-only transport and preserves signed URL query encoding', async () => {
    const request = vi.fn().mockResolvedValue(new Response('received', { status: 202 }));
    const result = await new WebhookHttpService({ request } as any).post('https://receiver.example/hook?sig=a%20b%2fc', { 'X-Neptune-Signature': 'signature' }, '{}', 5000);
    expect(result).toEqual({ status: 202, body: 'received' });
    expect(request).toHaveBeenCalledWith('https://receiver.example/hook', expect.objectContaining({ publicOnly: true, redirect: 'manual', query: '?sig=a%20b%2fc', method: 'POST', body: '{}' }));
  });

  it('does not follow a receiver redirect', async () => {
    const cancel = vi.fn();
    const request = vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 302, headers: { location: 'http://127.0.0.1/private' } }));
    await expect(new WebhookHttpService({ request } as any).post('https://receiver.example/hook', {}, '{}', 5000)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('reads only a bounded prefix and cancels a never-ending successful response', async () => {
    let pulls = 0;
    const cancel = vi.fn();
    const body = new ReadableStream({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(2048).fill(65)); }, cancel });
    const request = vi.fn().mockResolvedValue(new Response(body, { status: 200 }));
    const result = await new WebhookHttpService({ request } as any).post('https://receiver.example/hook', {}, '{}', 5000);
    expect(result.status).toBe(200);
    expect(Buffer.byteLength(result.body)).toBe(4000);
    expect(pulls).toBeLessThanOrEqual(3);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('retains successful headers when the optional body is unreadable', async () => {
    const request = vi.fn().mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.error(new Error('connection reset')); } }), { status: 200 }));
    expect(await new WebhookHttpService({ request } as any).post('https://receiver.example/hook', {}, '{}', 5000)).toEqual({ status: 200, body: '[response body unavailable]' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('ends a stalled response body at the shared request deadline', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const request = vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 200 }));
    const result = new WebhookHttpService({ request } as any).post('https://receiver.example/hook', {}, '{}', 5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toMatchObject({ status: 200, body: '[response body unavailable]' });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('records network failures as failed attempts with atomic failure counters', async () => {
    const prisma = {
      webhookSubscription: { findUnique: vi.fn().mockResolvedValue({ id: 'sub', tenantId: 'tenant', url: 'https://receiver.example/hook', secret: 'test-secret', status: 'active', failureCount: 0 }), update: vi.fn().mockResolvedValue({ failureCount: 1 }), updateMany: vi.fn() },
      webhookDelivery: { update: vi.fn().mockResolvedValue({}) },
    };
    const http = { post: vi.fn().mockRejectedValue(new Error('secret query must not be persisted')) };
    const service = new WebhookService(prisma as any, {} as any, http as any);
    await expect((service as any).deliverHandler({ subscriptionId: 'sub', eventType: 'test', deliveryId: '123', body: {} }, { id: 'job', attempts: 1 })).rejects.toThrow('Webhook delivery failed (HTTP 0)');
    expect(prisma.webhookDelivery.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', responseStatus: 0, responseBody: 'Webhook request failed' }) }));
    expect(prisma.webhookSubscription.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ failureCount: { increment: 1 } }) }));
  });

  it('keeps the delivery ID stable in the HMAC-signed console transport', async () => {
    const post = vi.fn().mockResolvedValue({ status: 200, body: 'ok' });
    const service = new DeliveryService({} as any, { post } as any);
    const result = await (service as any).dispatchNow({ url: 'https://receiver.example', secret: 'test-secret', eventType: 'test', payload: { value: 1 }, deliveryId: 'delivery-123', attempt: 2 });
    expect(result.ok).toBe(true);
    const [, headers, body] = post.mock.calls[0];
    expect(headers['X-Neptune-Delivery']).toBe('delivery-123');
    expect(headers['X-Neptune-Attempt']).toBe('2');
    expect(verifyNeptuneSignature(headers['X-Neptune-Signature'], body, 'test-secret')).toBe(true);
  });
});
