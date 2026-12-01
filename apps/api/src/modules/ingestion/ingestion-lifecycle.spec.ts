import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { IngestionService } from './ingestion.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';

function setup() {
  const prisma: any = {
    asset: { findFirst: vi.fn().mockResolvedValue({ tenantId: 'tenant', storageUrl: 's3://bucket/upload/tenant/valid.pdf', sizeBytes: 100n }) },
    ingestionJob: { create: vi.fn().mockResolvedValue({ id: 'job' }), findFirst: vi.fn(), update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }), findMany: vi.fn() },
    jobQueueItem: { create: vi.fn().mockResolvedValue({}) },
  };
  prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
  const queue = { enqueue: vi.fn() };
  const rag = { ingest: vi.fn() };
  const storage = { bucket: 'bucket', readObject: vi.fn().mockResolvedValue({ body: Buffer.from('%PDF-fixture'), contentType: 'application/pdf' }) };
  const http = new GatewayHttpService();
  const request = vi.spyOn(http, 'request');
  const service = new IngestionService(prisma, queue as any, rag as any, storage as any, http);
  return { service, prisma, queue, rag, storage, request };
}

describe('bounded tenant-owned document ingestion', () => {
  it.each(['file:///etc/passwd', 'http://127.0.0.1/internal', 'http://[::1]/internal', 'https://user:pass@example.com', 'http://localhost/a'])('rejects an invalid/private source before creating work: %s', async uri => {
    const { service, prisma, request } = setup();
    await expect(service.createJob({ tenantId: 'tenant', source: 'url', uri })).rejects.toThrow();
    expect(prisma.ingestionJob.create).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('refuses unsupported DOCX and byte-heavy pasted input before creating jobs', async () => {
    const { service, prisma } = setup();
    await expect(service.createJob({ tenantId: 'tenant', source: 'docx_upload', uri: 'file.docx' })).rejects.toThrow('not available');
    await expect(service.createJob({ tenantId: 'tenant', source: 'html_paste', rawText: '中'.repeat(800_000) })).rejects.toThrow('2 MB');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects unknown, unconfirmed and cross-tenant PDF references without fetching them', async () => {
    const { service, prisma, storage, request } = setup();
    prisma.asset.findFirst.mockResolvedValue(null);
    await expect(service.createJob({ tenantId: 'tenant', source: 'pdf_upload', uri: 'http://169.254.169.254/metadata' })).rejects.toThrow('Upload and confirm');
    expect(prisma.asset.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant', kind: 'upload', moderationStatus: 'passed', mimeType: 'application/pdf' });
    expect(storage.readObject).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
  });

  it('rechecks an owned PDF before SDK access and refuses disguised file content', async () => {
    const { service, storage } = setup();
    await expect((service as any).fetchS3Object('tenant', 'upload/tenant/valid.pdf')).resolves.toEqual(Buffer.from('%PDF-fixture'));
    expect(storage.readObject).toHaveBeenCalledWith('upload/tenant/valid.pdf', { maxBytes: 25 * 1024 * 1024, signal: expect.any(AbortSignal) });
    storage.readObject.mockResolvedValue({ body: Buffer.from('<html>wrong</html>'), contentType: 'application/pdf' });
    await expect((service as any).fetchS3Object('tenant', 'upload/tenant/valid.pdf')).rejects.toThrow('not a PDF');
  });

  it('rejects legacy asset records pointing to another tenant or bucket', async () => {
    const { service, prisma, storage } = setup();
    prisma.asset.findFirst.mockResolvedValue({ storageUrl: 's3://bucket/upload/other/file.pdf', sizeBytes: 5n });
    await expect((service as any).fetchS3Object('tenant', 'some-url')).rejects.toThrow('storage or size');
    prisma.asset.findFirst.mockResolvedValue({ storageUrl: 's3://other-bucket/upload/tenant/file.pdf', sizeBytes: 5n });
    await expect((service as any).fetchS3Object('tenant', 'some-url')).rejects.toThrow('storage location');
    expect(storage.readObject).not.toHaveBeenCalled();
  });

  it('writes job and durable queue payload in one transaction', async () => {
    const { service, prisma, queue } = setup();
    await expect(service.createJob({ tenantId: 'tenant', userId: 'user', source: 'html_paste', rawText: 'some html' })).resolves.toEqual({ jobId: 'job' });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.jobQueueItem.create.mock.calls[0][0].data.payload).toMatchObject({ tenantId: 'tenant', userId: 'user', jobId: 'job', rawText: 'some html' });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('fences mismatched queue ownership and completed jobs before ingestion', async () => {
    const { service, prisma, rag } = setup();
    prisma.ingestionJob.findFirst.mockResolvedValue(null);
    await (service as any).handleJob({ tenantId: 'other', jobId: 'job', source: 'url' });
    prisma.ingestionJob.findFirst.mockResolvedValue({ status: 'done', resultDocId: 'doc' });
    await (service as any).handleJob({ tenantId: 'tenant', jobId: 'job', source: 'url' });
    expect(rag.ingest).not.toHaveBeenCalled();
    expect(prisma.ingestionJob.update).not.toHaveBeenCalled();
  });

  it('uses DNS-pinned public transport with one total deadline and byte cap', async () => {
    const { service, request } = setup();
    request.mockResolvedValue(new Response('readable html'));
    await expect((service as any).fetchUrl('https://example.com/page?signature=secret')).resolves.toBe('readable html');
    expect(request).toHaveBeenCalledWith('https://example.com/page', expect.objectContaining({ query: '?signature=secret', publicOnly: true, redirect: 'manual', maxResponseBytes: 25 * 1024 * 1024, signal: expect.any(AbortSignal) }));
  });

  it('fences duplicate worker attempts and gives RAG a stable document id and cancellation signal', async () => {
    const { service, prisma, rag } = setup();
    prisma.ingestionJob.findFirst.mockResolvedValue({ id: 'job', tenantId: 'tenant', userId: null, source: 'html_paste', uri: null, attempt: 0, status: 'queued', tags: ['persisted'] });
    rag.ingest.mockResolvedValue({ docId: 'job', chunkCount: 1 });
    await (service as any).handleJob({ jobId: 'job', tenantId: 'tenant', source: 'html_paste', rawText: '<p>' + 'Source material. '.repeat(10) + '</p>', tags: ['untrusted-payload'] }, { attempts: 1 });
    expect(rag.ingest).toHaveBeenCalledWith(expect.objectContaining({ docId: 'job', signal: expect.any(AbortSignal), tags: ['persisted'] }));
    expect(prisma.ingestionJob.updateMany.mock.calls.at(-1)[0].where).toMatchObject({ tenantId: 'tenant', attempt: 1 });
    prisma.ingestionJob.updateMany.mockResolvedValueOnce({ count: 0 });
    await (service as any).handleJob({ jobId: 'job', tenantId: 'tenant', source: 'html_paste', rawText: 'Source material. '.repeat(10) }, { attempts: 1 });
    expect(rag.ingest).toHaveBeenCalledOnce();
  });
});
