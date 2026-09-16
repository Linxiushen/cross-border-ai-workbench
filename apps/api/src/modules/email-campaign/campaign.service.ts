import { Injectable, Logger, BadRequestException, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { JobQueueService } from '../queue/job-queue.service';
import { SegmentService } from './segment.service';
import { AlertService } from '../alert/alert.service';
import { env } from '../../common/env';

const QUEUE_SEND = 'email-campaign-send';
const BATCH_PER_JOB = 50;

interface CampaignSendJobPayload {
  campaignId: string;
  tenantId: string;
  sendIds: string[];
}

/**
 * Email campaign 引擎.
 *
 * 发送流程:
 *   1. launch() → 解析 segment 成 contacts → 给每个 contact 建 EmailSend (queued) → 分批 enqueue job_queue
 *   2. Worker 拉批 → 渲染模板（变量替换 + tracking pixel + 退订链接）→ 通过 provider 发送
 *   3. tracking: 收件人打开 → GET /email/track/open/:trackingId 1x1 gif → 标 opened
 *      点击 → GET /email/track/click/:trackingId?u=<url> → 标 clicked + 302 redirect
 *   4. 全部发完聚合统计到 campaign
 *
 * Provider: 复用 AlertService 的 Resend sink（生产应抽独立 EmailProvider 支持 SES/SendGrid）。
 */
@Injectable()
export class CampaignService implements OnModuleInit {
  private readonly logger = new Logger(CampaignService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueueService,
    private readonly segments: SegmentService,
    @Optional() private readonly alerts?: AlertService,
  ) {}

  onModuleInit() {
    this.queue.registerWorker(QUEUE_SEND, this.handleSendBatch.bind(this), { pollMs: 1500, batchSize: 3 });
  }

  // ─── Templates ───

  async upsertTemplate(input: { tenantId: string; id?: string; name: string; subject: string; bodyHtml: string; bodyText?: string }) {
    if (input.id) {
      return this.prisma.emailTemplate.update({
        where: { id: input.id },
        data: { name: input.name, subject: input.subject, bodyHtml: input.bodyHtml, bodyText: input.bodyText },
      });
    }
    return this.prisma.emailTemplate.create({
      data: { tenantId: input.tenantId, name: input.name, subject: input.subject, bodyHtml: input.bodyHtml, bodyText: input.bodyText },
    });
  }

  listTemplates(tenantId: string) {
    return this.prisma.emailTemplate.findMany({ where: { tenantId }, orderBy: { updatedAt: 'desc' } });
  }

  // ─── Campaigns ───

  async createCampaign(input: {
    tenantId: string;
    name: string;
    templateId?: string;
    segmentId?: string;
    subject: string;
    fromName?: string;
    fromEmail?: string;
    scheduledAt?: Date;
  }) {
    return this.prisma.emailCampaign.create({
      data: {
        tenantId: input.tenantId,
        name: input.name,
        templateId: input.templateId,
        segmentId: input.segmentId,
        subject: input.subject,
        fromName: input.fromName,
        fromEmail: input.fromEmail,
        scheduledAt: input.scheduledAt,
        status: input.scheduledAt ? 'scheduled' : 'draft',
      },
    });
  }

  listCampaigns(tenantId: string) {
    return this.prisma.emailCampaign.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async getCampaign(tenantId: string, id: string) {
    const c = await this.prisma.emailCampaign.findUnique({ where: { id } });
    if (!c || c.tenantId !== tenantId) throw new NotFoundException();
    return c;
  }

  /** 发起发送 —— 解析受众 + 建 sends + 入队 */
  async launch(tenantId: string, campaignId: string): Promise<{ recipients: number }> {
    const campaign = await this.getCampaign(tenantId, campaignId);
    if (campaign.status === 'sending' || campaign.status === 'sent') {
      throw new BadRequestException(`campaign already ${campaign.status}`);
    }
    if (!campaign.segmentId) throw new BadRequestException('campaign has no segment');
    const seg = await this.prisma.emailSegment.findUnique({ where: { id: campaign.segmentId } });
    if (!seg) throw new BadRequestException('segment not found');

    const contacts = await this.segments.resolveContacts(tenantId, seg.filter);
    if (contacts.length === 0) throw new BadRequestException('segment matched 0 contacts');

    // 建 sends
    const sendRows = contacts.map((c) => ({
      campaignId,
      contactId: c.id,
      tenantId,
      toEmail: c.email,
      status: 'queued' as const,
      trackingId: randomUUID().replace(/-/g, ''),
    }));
    // createMany 分批
    for (let i = 0; i < sendRows.length; i += 500) {
      await this.prisma.emailSend.createMany({ data: sendRows.slice(i, i + 500), skipDuplicates: true });
    }

    await this.prisma.emailCampaign.update({
      where: { id: campaignId },
      data: { status: 'sending', totalRecipients: contacts.length, startedAt: new Date() },
    });

    // 拉刚建的 sends，分批 enqueue
    const sends = await this.prisma.emailSend.findMany({
      where: { campaignId, status: 'queued' },
      select: { id: true },
    });
    for (let i = 0; i < sends.length; i += BATCH_PER_JOB) {
      const batch = sends.slice(i, i + BATCH_PER_JOB).map((s) => s.id);
      await this.queue.enqueue(QUEUE_SEND, { campaignId, tenantId, sendIds: batch } satisfies CampaignSendJobPayload, {
        maxAttempts: 3,
        priority: 40,
      });
    }
    return { recipients: contacts.length };
  }

  // ─── Worker ───

  private async handleSendBatch(payload: CampaignSendJobPayload): Promise<void> {
    const campaign = await this.prisma.emailCampaign.findUnique({
      where: { id: payload.campaignId },
      include: { template: true },
    });
    if (!campaign) return;
    if (campaign.status === 'paused') {
      this.logger.log(`campaign ${campaign.id} paused — skipping batch`);
      return;
    }

    const sends = await this.prisma.emailSend.findMany({
      where: { id: { in: payload.sendIds }, status: 'queued' },
      include: { contact: true },
    });

    for (const send of sends) {
      try {
        const html = this.renderBody(campaign, send);
        const ok = await this.deliver(send.toEmail, campaign.subject, html, campaign.fromEmail ?? undefined);
        await this.prisma.emailSend.update({
          where: { id: send.id },
          data: { status: ok ? 'sent' : 'failed', sentAt: new Date(), errorMessage: ok ? null : 'provider failed' },
        });
      } catch (e: any) {
        await this.prisma.emailSend.update({
          where: { id: send.id },
          data: { status: 'failed', errorMessage: e.message?.slice(0, 500) },
        });
      }
    }

    await this.recomputeStats(payload.campaignId);
  }

  /** 渲染 HTML body: 变量替换 + tracking pixel + 退订链接 */
  private renderBody(campaign: any, send: any): string {
    const baseUrl = process.env.PUBLIC_BASE_URL ?? 'http://localhost:3001';
    let html = campaign.template?.bodyHtml ?? `<p>${campaign.subject}</p>`;
    const vars: Record<string, string> = {
      firstName: send.contact?.firstName ?? 'there',
      email: send.toEmail,
      unsubscribeUrl: `${baseUrl}/api/v1/email/unsubscribe/${send.trackingId}`,
    };
    html = html.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => vars[k] ?? '');
    // tracking pixel
    const pixel = `<img src="${baseUrl}/api/v1/email/track/open/${send.trackingId}" width="1" height="1" style="display:none" alt="" />`;
    // 退订 footer
    const footer = `<div style="font-size:11px;color:#999;margin-top:24px">不想再收到？<a href="${vars.unsubscribeUrl}">退订</a></div>`;
    return html + pixel + footer;
  }

  private async deliver(to: string, subject: string, html: string, _from?: string): Promise<boolean> {
    const e = env();
    if (e.ALERT_EMAIL_PROVIDER === 'resend' && e.ALERT_RESEND_API_KEY) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${e.ALERT_RESEND_API_KEY}` },
          body: JSON.stringify({ from: e.ALERT_EMAIL_FROM, to: [to], subject, html }),
          signal: ctrl.signal,
        });
        return res.ok;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }
    // dev: 没配 provider 当作发成功（log only）
    this.logger.debug(`[email dev] to=${to} subject=${subject}`);
    return true;
  }

  // ─── Tracking ───

  async trackOpen(trackingId: string): Promise<void> {
    const send = await this.prisma.emailSend.findUnique({ where: { trackingId } });
    if (!send) return;
    await this.prisma.emailSend.update({
      where: { trackingId },
      data: {
        status: send.status === 'clicked' ? 'clicked' : 'opened',
        openCount: { increment: 1 },
        openedAt: send.openedAt ?? new Date(),
      },
    });
    await this.recomputeStats(send.campaignId);
  }

  async trackClick(trackingId: string): Promise<void> {
    const send = await this.prisma.emailSend.findUnique({ where: { trackingId } });
    if (!send) return;
    await this.prisma.emailSend.update({
      where: { trackingId },
      data: { status: 'clicked', clickCount: { increment: 1 }, clickedAt: send.clickedAt ?? new Date() },
    });
    await this.recomputeStats(send.campaignId);
  }

  async unsubscribe(trackingId: string): Promise<void> {
    const send = await this.prisma.emailSend.findUnique({ where: { trackingId } });
    if (!send) return;
    await this.prisma.emailContact.update({
      where: { id: send.contactId },
      data: { subscribed: false, unsubscribedAt: new Date() },
    }).catch(() => {});
    await this.prisma.emailSend.update({ where: { trackingId }, data: { status: 'unsubscribed' } });
    await this.recomputeStats(send.campaignId);
  }

  /** 重算 campaign 聚合统计 */
  private async recomputeStats(campaignId: string): Promise<void> {
    const grouped = await this.prisma.emailSend.groupBy({
      by: ['status'],
      where: { campaignId },
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const g of grouped) counts[g.status] = g._count._all;

    const sent = (counts.sent ?? 0) + (counts.delivered ?? 0) + (counts.opened ?? 0) + (counts.clicked ?? 0) + (counts.unsubscribed ?? 0);
    const opened = (counts.opened ?? 0) + (counts.clicked ?? 0);
    const total = Object.values(counts).reduce((s, c) => s + c, 0);
    const stillQueued = counts.queued ?? 0;

    await this.prisma.emailCampaign.update({
      where: { id: campaignId },
      data: {
        sentCount: sent,
        deliveredCount: sent,
        openCount: opened,
        clickCount: counts.clicked ?? 0,
        bounceCount: counts.bounced ?? 0,
        unsubscribeCount: counts.unsubscribed ?? 0,
        ...(stillQueued === 0 && total > 0 ? { status: 'sent', completedAt: new Date() } : {}),
      },
    }).catch(() => {});
  }

  async pause(tenantId: string, campaignId: string) {
    await this.getCampaign(tenantId, campaignId);
    return this.prisma.emailCampaign.update({ where: { id: campaignId }, data: { status: 'paused' } });
  }
}
