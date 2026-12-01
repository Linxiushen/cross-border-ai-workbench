import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PublishService } from './publish.service';
import { PublishController } from './publish.controller';
import { AmazonAdapter } from './adapters/amazon.adapter';
import { ShopifyAdapter } from './adapters/shopify.adapter';
import { TikTokAdapter } from './adapters/tiktok.adapter';
import { AddPublishTargetDto, CreatePublishProductDto } from './dto/publish.dto';

const product = { id: 'p1', tenantId: 't1', sku: 'sku', title: 'Premium wireless headphones', description: 'Wireless headphones for a comfortable everyday listening experience.', priceCents: 1299, quantity: 1, currency: 'USD', images: ['https://cdn.example.com/image.jpg'], bulletPoints: ['Comfortable fit'], brand: 'Acme', attributes: {} };
function fixture() {
  const target = { id: 'target', tenantId: 't1', channel: 'amazon', status: 'draft', product };
  const prisma = {
    publishProduct: { create: vi.fn(async ({ data }) => data), findUnique: vi.fn().mockResolvedValue({ ...product, targets: [target] }), findMany: vi.fn().mockResolvedValue([{ ...product, targets: [target] }]) },
    publishTarget: { findUnique: vi.fn().mockResolvedValue(target), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
  };
  const queue = { enqueue: vi.fn(), registerWorker: vi.fn() };
  const amazon = new AmazonAdapter();
  const publish = vi.spyOn(amazon, 'publish');
  const svc = new PublishService(prisma as any, queue as any, amazon, new ShopifyAdapter(), new TikTokAdapter());
  return { svc, prisma, queue, target, publish };
}

describe('PublishService — honest delivery capabilities', () => {
  it('declares format validation/export availability independently of external publishing', () => {
    expect(fixture().svc.supportedChannels()).toHaveLength(3);
    for (const capability of fixture().svc.supportedChannels()) expect(capability).toMatchObject({ publishingAvailable: false, validationAvailable: true, exportAvailable: true, reason: expect.any(String) });
  });

  it('validation stores a preview as draft, without enqueuing', async () => {
    const { svc, prisma, queue } = fixture();
    const result = await svc.validateTarget('t1', 'target');
    expect(result).toMatchObject({ ok: true, validationScope: 'local-format' });
    expect(result.channelPayload?.attributes.item_name[0].value).toBe(product.title);
    expect(prisma.publishTarget.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'draft' }) }));
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('rejects single and bulk publication without any provider call or queue entry', async () => {
    const { svc, queue, publish, prisma } = fixture();
    await expect(svc.publishTarget('t1', 'target')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.publishAll('t1', 'p1')).rejects.toBeInstanceOf(BadRequestException);
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(prisma.publishTarget.update).not.toHaveBeenCalled();
  });

  it('exports the server-generated payload and explicitly identifies it as not published', async () => {
    const { svc, queue } = fixture();
    const result = await svc.exportTarget('t1', 'target');
    expect(result.externallyPublished).toBe(false);
    expect(result.channelPayload).toMatchObject({ requirements: 'LISTING' });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('rejects export of invalid content', async () => {
    const { svc, target } = fixture();
    target.product.title = '';
    try { await expect(svc.exportTarget('t1', 'target')).rejects.toBeInstanceOf(BadRequestException); }
    finally { target.product.title = 'Premium wireless headphones'; }
  });

  it('protects all target operations from cross-tenant access, including corrupt target/product ownership', async () => {
    const { svc, prisma, target } = fixture();
    await expect(svc.validateTarget('other', 'target')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.exportTarget('other', 'target')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.publishTarget('other', 'target')).rejects.toBeInstanceOf(NotFoundException);
    prisma.publishTarget.findUnique.mockResolvedValue({ ...target, product: { ...product, tenantId: 'other' } });
    await expect(svc.validateTarget('t1', 'target')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.publishTarget.update).not.toHaveBeenCalled();
  });

  it('does not expose legacy fake external IDs as verified published records', async () => {
    const { svc, prisma, target } = fixture();
    prisma.publishProduct.findUnique.mockResolvedValue({ ...product, targets: [{ ...target, status: 'published', externalId: 'fake', externalUrl: 'https://example.com/fake' }] } as any);
    const result = await svc.getProduct('t1', 'p1');
    expect(result.targets[0]).toMatchObject({ status: 'failed', legacyStatus: 'published', externalId: null, externalUrl: null, externallyPublished: false });
  });

  it('marks stranded old jobs failed, and the legacy worker can never write published', async () => {
    const { svc, prisma, queue, publish } = fixture();
    await svc.onModuleInit();
    expect(prisma.publishTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }));
    const worker = queue.registerWorker.mock.calls[0][1] as (payload: unknown) => Promise<void>;
    await expect(worker({ tenantId: 't1', targetId: 'target' })).rejects.toThrow('真实店铺发布尚未实现');
    expect(publish).not.toHaveBeenCalled();
    expect(prisma.publishTarget.update.mock.calls.every(([args]) => args.data.status !== 'published')).toBe(true);
    prisma.publishTarget.update.mockClear();
    await expect(worker({ tenantId: 'other', targetId: 'target' })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.publishTarget.update).not.toHaveBeenCalled();
  });

  it('never accepts tenantId or userId from a create-product body', async () => {
    const { svc, prisma } = fixture();
    const controller = new PublishController(svc);
    await controller.createProduct({ tenantId: 'trusted', userId: 'trusted-user', email: '' }, { ...product, tenantId: 'attacker', userId: 'attacker-user' } as any);
    expect(prisma.publishProduct.create.mock.calls[0][0].data).toMatchObject({ tenantId: 'trusted', userId: 'trusted-user' });
  });

  it.each([{ priceCents: -1 }, { priceCents: 1.5 }, { quantity: -1 }, { quantity: 1.1 }, { images: ['javascript:alert(1)'] }, { attributes: [] }, { title: ' ' }, { currency: 'usd' }])('rejects malformed product values %j', (invalid) => {
    const dto = plainToInstance(CreatePublishProductDto, { ...product, ...invalid });
    expect(validateSync(dto).length).toBeGreaterThan(0);
  });

  it('rejects unsupported channels at the DTO boundary', () => {
    expect(validateSync(plainToInstance(AddPublishTargetDto, { channel: 'unknown' }))).not.toHaveLength(0);
  });
});
