import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CampaignService } from './campaign.service';

const configuration = vi.hoisted(() => ({ ALERT_EMAIL_PROVIDER: 'resend', ALERT_RESEND_API_KEY: 'fixture-key', ALERT_EMAIL_FROM: 'verified@example.com' }));
vi.mock('../../common/env', () => ({ env: () => configuration }));

function setup() {
  const campaign = { id: 'campaign', tenantId: 'tenant', status: 'draft', segmentId: 'segment', templateId: 'template', updatedAt: new Date(), totalRecipients: 2, subject: 'Hello', template: { tenantId: 'tenant', bodyHtml: '<p>{{firstName}}</p>' } };
  const prisma: any = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'campaign' }]),
    emailCampaign: { findUnique: vi.fn().mockResolvedValue(campaign), findFirst: vi.fn().mockResolvedValue({ id: campaign.id }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    emailTemplate: { findFirst: vi.fn().mockResolvedValue({ id: 'template' }), update: vi.fn() },
    emailSegment: { findUnique: vi.fn().mockResolvedValue({ tenantId: 'tenant', filter: {} }) },
    emailSend: { createMany: vi.fn(), count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([{ id: 'send' }]), updateMany: vi.fn().mockResolvedValue({ count: 1 }), groupBy: vi.fn().mockResolvedValue([{ status: 'queued', _count: { _all: 2, sentAt: 0, openedAt: 0, clickedAt: 0 } }]), findUnique: vi.fn() },
    emailContact: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    jobQueueItem: { create: vi.fn().mockResolvedValue({ id: 1n }) },
  };
  prisma.$transaction = vi.fn(async (work: any) => work(prisma));
  const queue = { enqueue: vi.fn() };
  const segments = { resolveContacts: vi.fn().mockResolvedValue([{ id: 'contact-1', email: 'a@example.com' }, { id: 'contact-2', email: 'b@example.com' }]) };
  const service = new CampaignService(prisma, queue as any, segments as any);
  return { prisma, queue, segments, campaign, service };
}

beforeEach(() => { configuration.ALERT_EMAIL_PROVIDER = 'resend'; configuration.ALERT_RESEND_API_KEY = 'fixture-key'; });
afterEach(() => vi.unstubAllGlobals());

describe('email campaign truthful delivery and ownership', () => {
  it('rejects launch before audience/queue mutation when no real provider exists', async () => {
    const { service, prisma, segments } = setup();
    configuration.ALERT_EMAIL_PROVIDER = 'log';
    await expect(service.launch('tenant', 'campaign')).rejects.toThrow('未配置真实邮件服务');
    expect(segments.resolveContacts).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(await (service as any).deliver('a@example.com', 's', 'body')).toBe(false);
  });

  it('creates recipients and durable jobs inside the same claimed transaction', async () => {
    const { service, prisma, queue } = setup();
    await expect(service.launch('tenant', 'campaign')).resolves.toEqual({ recipients: 2 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.emailCampaign.updateMany.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant', status: 'draft', updatedAt: expect.any(Date) });
    expect(prisma.emailSend.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(prisma.jobQueueItem.create.mock.calls[0][0].data.payload).toEqual({ tenantId: 'tenant', campaignId: 'campaign', sendIds: ['send'] });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('losing a concurrent launch cannot create or enqueue recipients', async () => {
    const { service, prisma } = setup();
    prisma.emailCampaign.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.launch('tenant', 'campaign')).rejects.toThrow('campaign changed');
    expect(prisma.emailSend.createMany).not.toHaveBeenCalled();
    expect(prisma.jobQueueItem.create).not.toHaveBeenCalled();
  });

  it('resume reuses the original audience; failed deliveries cannot be blindly relaunched', async () => {
    const { service, campaign, segments, prisma } = setup();
    campaign.status = 'paused';
    await service.launch('tenant', campaign.id);
    expect(segments.resolveContacts).not.toHaveBeenCalled();
    expect(prisma.emailSend.createMany).not.toHaveBeenCalled();
    campaign.status = 'failed';
    await expect(service.launch('tenant', campaign.id)).rejects.toThrow('cannot launch');
  });

  it('refuses foreign legacy template and foreign job ownership before delivery', async () => {
    const { service, campaign } = setup();
    campaign.status = 'sending'; campaign.template.tenantId = 'other';
    const deliver = vi.spyOn(service as any, 'deliver');
    await expect((service as any).handleSendBatch({ tenantId: 'tenant', campaignId: 'campaign', sendIds: ['send'] })).rejects.toThrow('ownership');
    await (service as any).handleSendBatch({ tenantId: 'other', campaignId: 'campaign', sendIds: ['send'] });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('a duplicate send claim never calls the provider', async () => {
    const { service, campaign, prisma } = setup();
    campaign.status = 'sending';
    prisma.emailSend.updateMany.mockResolvedValue({ count: 0 });
    const deliver = vi.spyOn(service as any, 'deliver');
    await (service as any).handleSendBatch({ tenantId: 'tenant', campaignId: 'campaign', sendIds: ['send'] });
    expect(deliver).not.toHaveBeenCalled();
    expect(prisma.emailSend.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant', campaignId: 'campaign', errorMessage: null });
    expect(prisma.emailSend.updateMany.mock.calls[0][0].where.contact).toEqual({ tenantId: 'tenant', subscribed: true, bounced: false });
  });

  it('does not repeat a successful provider request when status persistence fails', async () => {
    const { service, campaign, prisma } = setup();
    campaign.status = 'sending';
    prisma.emailSend.findMany.mockResolvedValue([{ id: 'send', toEmail: 'a@example.com', trackingId: 'tracking', contact: { firstName: 'A' } }]);
    const deliver = vi.spyOn(service as any, 'deliver').mockResolvedValue(true);
    prisma.emailSend.updateMany.mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error('db unavailable'));
    await expect((service as any).handleSendBatch({ tenantId: 'tenant', campaignId: 'campaign', sendIds: ['send'] })).rejects.toThrow('db unavailable');
    expect(deliver).toHaveBeenCalledOnce();
    expect(prisma.emailSend.updateMany).toHaveBeenCalledTimes(2);
  });

  it('escapes contact variables and uses one stable idempotency key per send', async () => {
    const { service, campaign } = setup();
    const html = (service as any).renderBody(campaign, { toEmail: 'a@example.com', trackingId: 'abc', contact: { firstName: '<img src=x onerror=alert(1)>' } });
    expect(html).toContain('&lt;img'); expect(html).not.toContain('<img src=x');
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 })); vi.stubGlobal('fetch', fetch);
    expect(await (service as any).deliver('a@example.com', 'subject', html, undefined, 'send-id')).toBe(true);
    expect(fetch.mock.calls[0][1].headers['Idempotency-Key']).toBe('campaign-send/send-id');
  });

  it('does not report acceptance as delivery or failed batches as sent', async () => {
    const { service, prisma } = setup();
    prisma.emailSend.groupBy.mockResolvedValue([{ status: 'sent', _count: { _all: 1, sentAt: 1, openedAt: 0, clickedAt: 0 } }, { status: 'failed', _count: { _all: 1, sentAt: 0, openedAt: 0, clickedAt: 0 } }]);
    await (service as any).recomputeStats('tenant', 'campaign');
    expect(prisma.emailCampaign.updateMany.mock.calls[0][0].data).toMatchObject({ sentCount: 1, deliveredCount: 0 });
    expect(prisma.emailCampaign.updateMany.mock.calls[1][0]).toMatchObject({ where: { tenantId: 'tenant', status: 'sending' }, data: { status: 'failed' } });
  });

  it('tracking cannot promote queued/failed mail and unsubscribe preserves tenant ownership', async () => {
    const { service, prisma } = setup();
    prisma.emailSend.findUnique.mockResolvedValue({ tenantId: 'tenant', campaignId: 'campaign', contactId: 'contact', status: 'failed' });
    await service.trackOpen('token');
    expect(prisma.emailSend.updateMany.mock.calls[0][0].where.status.in).not.toContain('failed');
    await service.unsubscribe('token');
    expect(prisma.emailContact.updateMany.mock.calls[0][0].where).toEqual({ id: 'contact', tenantId: 'tenant' });
  });

  it('does not report successful unsubscribe or change send status when the contact write fails', async () => {
    const { service, prisma } = setup();
    prisma.emailSend.findUnique.mockResolvedValue({ tenantId: 'tenant', campaignId: 'campaign', contactId: 'contact', status: 'sent' });
    prisma.emailContact.updateMany.mockRejectedValueOnce(new Error('contact update unavailable'));
    await expect(service.unsubscribe('token')).rejects.toThrow('contact update unavailable');
    expect(prisma.emailSend.updateMany).not.toHaveBeenCalled();
    expect(prisma.emailCampaign.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to complete unsubscribe when its tenant-scoped contact no longer exists', async () => {
    const { service, prisma } = setup();
    prisma.emailSend.findUnique.mockResolvedValue({ tenantId: 'tenant', campaignId: 'campaign', contactId: 'contact', status: 'sent' });
    prisma.emailContact.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.unsubscribe('token')).rejects.toThrow();
    expect(prisma.emailSend.updateMany).not.toHaveBeenCalled();
  });

  it('uses one transaction for both unsubscribe writes and propagates a missing send so the contact change rolls back', async () => {
    const { service, prisma } = setup();
    prisma.emailSend.findUnique.mockResolvedValue({ tenantId: 'tenant', campaignId: 'campaign', contactId: 'contact', status: 'sent' });
    prisma.emailSend.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.unsubscribe('token')).rejects.toThrow('unsubscribe record not found');
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.emailContact.updateMany).toHaveBeenCalledOnce();
    expect(prisma.emailCampaign.updateMany).not.toHaveBeenCalled();
    expect(prisma.emailSend.updateMany.mock.calls[0][0].where).toEqual({ trackingId: 'token', tenantId: 'tenant', contactId: 'contact' });
  });

  it('keeps accepted/open/click history after unsubscribe without promoting acceptance to delivery', async () => {
    const { service, prisma } = setup();
    prisma.emailSend.groupBy.mockResolvedValue([
      { status: 'unsubscribed', _count: { _all: 2, sentAt: 2, openedAt: 1, clickedAt: 1 } },
      { status: 'sent', _count: { _all: 1, sentAt: 1, openedAt: 0, clickedAt: 0 } },
    ]);
    // Only the one recipient with open/click evidence is known delivered.
    prisma.emailSend.count.mockResolvedValue(1);
    await (service as any).recomputeStats('tenant', 'campaign');
    expect(prisma.emailCampaign.updateMany.mock.calls[0][0].data).toMatchObject({ sentCount: 3, openCount: 1, clickCount: 1, deliveredCount: 1, unsubscribeCount: 2 });
    expect(prisma.emailSend.groupBy.mock.calls[0][0]).toMatchObject({ where: { campaignId: 'campaign', tenantId: 'tenant' }, _count: { sentAt: true, openedAt: true, clickedAt: true } });
    expect(prisma.emailSend.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: 'tenant', campaignId: 'campaign' }) }));
  });

  it('locks the campaign before reading each snapshot and prevents an older computation from overwriting newer counters', async () => {
    const { service, prisma } = setup();
    let value = 1; let reads = 0; let firstRead!: () => void; let releaseFirst!: () => void;
    const readStarted = new Promise<void>((resolve) => { firstRead = resolve; });
    const finishFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let lockTail = Promise.resolve(); const written: number[] = [];
    prisma.emailSend.groupBy.mockRejectedValue(new Error('unscoped aggregate must not run'));
    prisma.emailSend.count.mockRejectedValue(new Error('unscoped count must not run'));
    prisma.emailCampaign.updateMany.mockRejectedValue(new Error('unscoped campaign write must not run'));
    prisma.$transaction.mockImplementation(async (work: any) => {
      let release!: () => void; let hasLock = false;
      const tx = {
        $queryRaw: vi.fn(async () => {
          const predecessor = lockTail; lockTail = new Promise<void>((resolve) => { release = resolve; });
          await predecessor; hasLock = true; return [{ id: 'campaign' }];
        }),
        emailSend: {
          groupBy: vi.fn(async () => {
            if (!hasLock) throw new Error('aggregate read before lock');
            const snapshot = value;
            if (++reads === 1) { firstRead(); await finishFirst; }
            return [{ status: 'sent', _count: { _all: snapshot, sentAt: snapshot, openedAt: 0, clickedAt: 0 } }];
          }),
          count: vi.fn(async () => { if (!hasLock) throw new Error('delivery count before lock'); return 0; }),
        },
        emailCampaign: { updateMany: vi.fn(async ({ data }: any) => { if (typeof data.sentCount === 'number') written.push(data.sentCount); return { count: 1 }; }) },
      };
      try { return await work(tx); } finally { if (hasLock) release(); }
    });
    const first = (service as any).recomputeStats('tenant', 'campaign'); await readStarted;
    value = 2; const second = (service as any).recomputeStats('tenant', 'campaign');
    await Promise.resolve(); await Promise.resolve();
    expect(reads).toBe(1);
    releaseFirst(); await Promise.all([first, second]);
    expect(written).toEqual([1, 2]);
    expect(prisma.emailSend.groupBy).not.toHaveBeenCalled();
    expect(prisma.emailSend.count).not.toHaveBeenCalled();
    expect(prisma.emailCampaign.updateMany).not.toHaveBeenCalled();
  });
});
