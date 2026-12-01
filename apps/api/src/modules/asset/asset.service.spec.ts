import { describe, expect, it, vi } from 'vitest';
import { AssetService } from './asset.service';

function setup(overrides: Record<string, unknown> = {}) {
  const row = { id: 'asset', tenantId: 'tenant', kind: 'upload', mimeType: 'image/png', sizeBytes: 4n,
    storageUrl: 's3://assets/key', cdnUrl: 'https://assets.example/key', metadata: { key: 'key' }, ...overrides };
  const prisma = { asset: {
    findUnique: vi.fn().mockResolvedValue(row), update: vi.fn().mockImplementation(async ({ data }) => ({ ...row, ...data })),
    create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'asset', ...data })),
  } };
  const storage = { bucket: 'assets', buildKey: vi.fn().mockReturnValue('key'),
    createUploadUrl: vi.fn().mockResolvedValue({ uploadUrl: 'signed', publicUrl: row.cdnUrl, expiresIn: 900 }),
    headObject: vi.fn().mockResolvedValue({ size: 4, contentType: 'image/png' }),
  };
  return { prisma, storage, service: new AssetService(prisma as any, storage as any) };
}

describe('upload intents and confirmation', () => {
  it('normalizes spreadsheet MIME consistently with direct upload and binds declared bytes', async () => {
    const { service, storage, prisma } = setup();
    const intent = await service.createUploadIntent({ tenantId: 'tenant', userId: 'user', filename: 'report.xlsx', mimeType: 'application/octet-stream', sizeBytes: 4 });
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    expect(storage.createUploadUrl).toHaveBeenCalledWith(expect.objectContaining({ mimeType: mime, contentLength: 4 }));
    expect(prisma.asset.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ mimeType: mime }) }));
    expect(intent.headers['Content-Type']).toBe(mime);
  });

  it.each([0, -1, NaN, Infinity, 1.5, 50 * 1024 * 1024 + 1])('rejects invalid declared size %s before issuing a URL', async (sizeBytes) => {
    const { service, storage } = setup();
    await expect(service.createUploadIntent({ tenantId: 'tenant', userId: 'user', filename: 'image.png', mimeType: 'image/png', sizeBytes })).rejects.toThrow();
    expect(storage.createUploadUrl).not.toHaveBeenCalled();
  });

  it('rejects unsupported presigned file types before storage or database writes', async () => {
    const { service, storage, prisma } = setup();
    await expect(service.createUploadIntent({ tenantId: 'tenant', userId: 'user', filename: 'script.exe', mimeType: 'application/x-msdownload', sizeBytes: 4 })).rejects.toThrow();
    expect(storage.createUploadUrl).not.toHaveBeenCalled();
    expect(prisma.asset.create).not.toHaveBeenCalled();
  });

  it.each([
    { size: 50 * 1024 * 1024 + 1, contentType: 'image/png' },
    { size: 0, contentType: 'image/png' },
    { size: 5, contentType: 'image/png' },
    { size: 4, contentType: 'text/html' },
  ])('does not mark mismatched or oversized stored objects as passed: %j', async (head) => {
    const { service, storage, prisma } = setup();
    storage.headObject.mockResolvedValue(head);
    await expect(service.confirmUpload('tenant', 'asset')).rejects.toThrow();
    expect(prisma.asset.update).not.toHaveBeenCalled();
  });

  it('only confirms upload assets from the same tenant', async () => {
    for (const row of [{ tenantId: 'another' }, { kind: 'generated' }]) {
      const { service, storage, prisma } = setup(row);
      await expect(service.confirmUpload('tenant', 'asset')).rejects.toThrow();
      expect(storage.headObject).not.toHaveBeenCalled();
      expect(prisma.asset.update).not.toHaveBeenCalled();
    }
  });

  it('confirms a matching object and preserves the canonical MIME', async () => {
    const { service } = setup();
    await expect(service.confirmUpload('tenant', 'asset')).resolves.toEqual({ id: 'asset', cdnUrl: 'https://assets.example/key', sizeBytes: 4, mimeType: 'image/png' });
  });
});
