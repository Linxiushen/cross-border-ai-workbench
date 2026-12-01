import { Injectable, Logger, BadRequestException, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
      if (!await this.prisma.emailTemplate.findFirst({ where: { id: input.id, tenantId: input.tenantId }, select: { id: true } })) throw new NotFoundException('template not found');
      return this.prisma.emailTemplate.update({
        where: { id: input.id, tenantId: input.tenantId },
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
    if (input.templateId && !await this.prisma.emailTemplate.findFirst({ where: { id: input.templateId, tenantId: input.tenantId }, select: { id: true } })) throw new NotFoundException('template not found');
    if (input.segmentId && !await this.prisma.emailSegment.findFirst({ where: { id: input.segmentId, tenantId: input.tenantId }, select: { id: true } })) throw new NotFoundException('segment not found');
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
    if (!['draft', 'scheduled', 'paused'].includes(campaign.status)) throw new BadRequestException(`campaign cannot launch from ${campaign.status}`);
    this.requireProvider();
    if (campaign.templateId && !await this.prisma.emailTemplate.findFirst({ where: { id: campaign.templateId, tenantId }, select: { id: true } })) throw new NotFoundException('template not found');
    if (!campaign.segmentId) throw new BadRequestException('campaign has no segment');
    const seg = await this.prisma.emailSegment.findUnique({ where: { id: campaign.segmentId } });
    if (!seg || seg.tenantId !== tenantId) throw new BadRequestException('segment not found');

    const contacts = campaign.status === 'paused' ? [] : await this.segments.resolveContacts(tenantId, seg.filter);
    if (campaign.status !== 'paused' && contacts.length === 0) throw new BadRequestException('segment matched 0 contacts');
    // One conditional claim and one transaction for recipients AND durable jobs.
    // Concurrent launches cannot create duplicate audiences; enqueue failure
    // cannot strand a partially launched campaign.
    const result = await this.prisma.$transaction(async tx => {
      const claim = await tx.emailCampaign.updateMany({
        where: { id: campaignId, tenantId, status: campaign.status, updatedAt: campaign.updatedAt },
        data: { status: 'sending', completedAt: null, ...(campaign.status !== 'paused' ? { startedAt: new Date(), totalRecipients: contacts.length } : {}) },
      });
      if (claim.count !== 1) throw new BadRequestException('campaign changed; refresh before launching');
      if (campaign.status !== 'paused') {
        if (await tx.emailSend.count({ where: { campaignId, tenantId } })) throw new BadRequestException('campaign already has delivery records');
        const rows = contacts.map(c => ({ id: randomUUID(), campaignId, contactId: c.id, tenantId, toEmail: c.email, status: 'queued' as const, trackingId: randomUUID().replace(/-/g, '') }));
        for (let i = 0; i < rows.length; i += 500) await tx.emailSend.createMany({ data: rows.slice(i, i + 500) });
      }
      const sends = await tx.emailSend.findMany({ where: { campaignId, tenantId, status: 'queued', errorMessage: null }, select: { id: true } });
      for (let i = 0; i < sends.length; i += BATCH_PER_JOB) {
        const payload: CampaignSendJobPayload = { campaignId, tenantId, sendIds: sends.slice(i, i + BATCH_PER_JOB).map(s => s.id) };
        await tx.jobQueueItem.create({ data: { queue: QUEUE_SEND, payload: { ...payload }, priority: 40, maxAttempts: 3, runAt: new Date() } });
      }
      return { recipients: campaign.status === 'paused' ? campaign.totalRecipients : contacts.length };
    }, { timeout: 30_000 });
    await this.recomputeStats(tenantId, campaignId);
    return result;
  }

  // ─── Worker ───

  private async handleSendBatch(payload: CampaignSendJobPayload): Promise<void> {
    const campaign = await this.prisma.emailCampaign.findUnique({
      where: { id: payload.campaignId },
      include: { template: true },
    });
    if (!campaign || campaign.tenantId !== payload.tenantId || campaign.status !== 'sending') return;
    if (campaign.template && campaign.template.tenantId !== payload.tenantId) throw new Error('Campaign template ownership invalid');
    this.requireProvider();

    const sends = await this.prisma.emailSend.findMany({
      where: { id: { in: payload.sendIds }, campaignId: campaign.id, tenantId: payload.tenantId, status: 'queued', errorMessage: null },
      include: { contact: true },
    });

    for (const send of sends) {
      // A pause or unsubscribe committed after batch lookup must stop the next
      // recipient. A provider request already sent cannot be rolled back.
      const active = await this.prisma.emailCampaign.findFirst({ where: { id: campaign.id, tenantId: payload.tenantId, status: 'sending' }, select: { id: true } });
      if (!active) break;
      const claim = `delivery_pending:${randomUUID()}`;
      const owned = { id: send.id, campaignId: campaign.id, tenantId: payload.tenantId, status: 'queued' as const, errorMessage: claim };
      const claimed = await this.prisma.emailSend.updateMany({
        where: { ...owned, errorMessage: null, contact: { tenantId: payload.tenantId, subscribed: true, bounced: false } },
        data: { errorMessage: claim },
      });
      if (claimed.count !== 1) {
        await this.prisma.emailSend.updateMany({
          where: { ...owned, errorMessage: null, contact: { tenantId: payload.tenantId, OR: [{ subscribed: false }, { bounced: true }] } },
          data: { status: 'unsubscribed' },
        });
        continue;
      }
      let ok = false;
      try {
        const html = this.renderBody(campaign, send);
        ok = await this.deliver(send.toEmail, campaign.subject, html, campaign.fromEmail ?? undefined, send.id);
      } catch { /* Preserve only a safe diagnostic, never upstream payloads. */ }
      // Persist separately from delivery: a database error must never turn a
      // successful external side effect into an automatic repeat.
      await this.prisma.emailSend.updateMany({ where: owned, data: { status: ok ? 'sent' : 'failed', sentAt: ok ? new Date() : null, errorMessage: ok ? null : 'provider failed or outcome uncertain; inspect before retry' } });
    }

    await this.recomputeStats(payload.tenantId, payload.campaignId);
  }

  /** 渲染 HTML body: 变量替换 + tracking pixel + 退订链接 */
  private renderBody(campaign: any, send: any): string {
    const baseUrl = process.env.PUBLIC_BASE_URL ?? 'http://localhost:3001';
    let html = campaign.template?.bodyHtml ?? `<p>${escapeHtml(campaign.subject)}</p>`;
    const vars: Record<string, string> = {
      firstName: send.contact?.firstName ?? 'there',
      email: send.toEmail,
      unsubscribeUrl: `${baseUrl}/api/v1/email/unsubscribe/${send.trackingId}`,
    };
    html = html.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => escapeHtml(vars[k] ?? ''));
    // tracking pixel
    const pixel = `<img src="${escapeHtml(baseUrl)}/api/v1/email/track/open/${encodeURIComponent(send.trackingId)}" width="1" height="1" style="display:none" alt="" />`;
    // 退订 footer
    const footer = `<div style="font-size:11px;color:#999;margin-top:24px">不想再收到？<a href="${escapeHtml(vars.unsubscribeUrl)}">退订</a></div>`;
    return html + pixel + footer;
  }

  private requireProvider(): void {
    const e = env();
    if (e.ALERT_EMAIL_PROVIDER !== 'resend' || !e.ALERT_RESEND_API_KEY) throw new BadRequestException('未配置真实邮件服务，请先配置 Resend API Key 与发件地址');
  }

  private async deliver(to: string, subject: string, html: string, from?: string, sendId?: string): Promise<boolean> {
    const e = env();
    if (e.ALERT_EMAIL_PROVIDER === 'resend' && e.ALERT_RESEND_API_KEY) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${e.ALERT_RESEND_API_KEY}`, ...(sendId ? { 'Idempotency-Key': `campaign-send/${sendId}` } : {}) },
          body: JSON.stringify({ from: from ?? e.ALERT_EMAIL_FROM, to: [to], subject, html }),
          signal: ctrl.signal,
        });
        await res.body?.cancel().catch(() => {});
        return res.ok;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }
    return false;
  }

  // ─── Tracking ───

  async trackOpen(trackingId: string): Promise<void> {
    const send = await this.prisma.emailSend.findUnique({ where: { trackingId } });
    if (!send) return;
    await this.prisma.emailSend.updateMany({
      where: { trackingId, tenantId: send.tenantId, status: { in: ['sent', 'delivered', 'opened', 'clicked'] } },
      data: {
        openCount: { increment: 1 },
        openedAt: send.openedAt ?? new Date(),
      },
    });
    await this.prisma.emailSend.updateMany({ where: { trackingId, tenantId: send.tenantId, status: { in: ['sent', 'delivered'] } }, data: { status: 'opened' } });
    await this.recomputeStats(send.tenantId, send.campaignId);
  }

  async trackClick(trackingId: string): Promise<void> {
    const send = await this.prisma.emailSend.findUnique({ where: { trackingId } });
    if (!send) return;
    await this.prisma.emailSend.updateMany({
      where: { trackingId, tenantId: send.tenantId, status: { in: ['sent', 'delivered', 'opened', 'clicked'] } },
      data: { status: 'clicked', clickCount: { increment: 1 }, clickedAt: send.clickedAt ?? new Date() },
    });
    await this.recomputeStats(send.tenantId, send.campaignId);
  }

  async unsubscribe(trackingId: string): Promise<void> {
    const send = await this.prisma.emailSend.findUnique({ where: { trackingId } });
    if (!send) return;
    await this.prisma.$transaction(async tx => {
      const contact = await tx.emailContact.updateMany({
        where: { id: send.contactId, tenantId: send.tenantId },
        data: { subscribed: false, unsubscribedAt: new Date() },
      });
      if (contact.count !== 1) throw new NotFoundException('unsubscribe contact not found');
      const updated = await tx.emailSend.updateMany({
        where: { trackingId, tenantId: send.tenantId, contactId: send.contactId }, data: { status: 'unsubscribed' },
      });
      if (updated.count !== 1) throw new NotFoundException('unsubscribe record not found');
    });
    await this.recomputeStats(send.tenantId, send.campaignId);
  }

  /** 重算 campaign 聚合统计 */
  private async recomputeStats(tenantId: string, campaignId: string): Promise<void> {
    await this.prisma.$transaction(async tx => {
    // Serialize complete snapshots per campaign. Acquire before every read so
    // an earlier tracking/batch callback cannot overwrite newer counters.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM email_campaigns
      WHERE id = ${campaignId}::uuid AND tenant_id = ${tenantId}::uuid
      FOR UPDATE
    `;
    if (!locked.length) return;
    const grouped = await tx.emailSend.groupBy({
      by: ['status'],
      where: { campaignId, tenantId },
      _count: { _all: true, sentAt: true, openedAt: true, clickedAt: true },
    });
    const counts: Record<string, number> = {};
    for (const g of grouped) counts[g.status] = g._count._all;

    // These timestamps describe events that already happened. A later
    // unsubscribe changes current status, but cannot erase those events.
    const sent = grouped.reduce((sum, g) => sum + g._count.sentAt, 0);
    const opened = grouped.reduce((sum, g) => sum + g._count.openedAt, 0);
    const clicked = grouped.reduce((sum, g) => sum + g._count.clickedAt, 0);
    // Acceptance is not delivery. No deliveredAt column exists, so retain only
    // current delivered status or actual open/click evidence, counted once.
    const delivered = await tx.emailSend.count({ where: { campaignId, tenantId,
      OR: [{ status: 'delivered' }, { openedAt: { not: null } }, { clickedAt: { not: null } }] } });
    const total = Object.values(counts).reduce((s, c) => s + c, 0);
    const stillQueued = counts.queued ?? 0;

    await tx.emailCampaign.updateMany({
      where: { id: campaignId, tenantId },
      data: {
        sentCount: sent,
        deliveredCount: delivered,
        openCount: opened,
        clickCount: clicked,
        bounceCount: counts.bounced ?? 0,
        unsubscribeCount: counts.unsubscribed ?? 0,
      },
    });
    if (stillQueued === 0 && total > 0) await tx.emailCampaign.updateMany({
      where: { id: campaignId, tenantId, status: 'sending' },
      data: { status: (counts.failed ?? 0) + (counts.bounced ?? 0) > 0 ? 'failed' : 'sent', completedAt: new Date() },
    });
    });
  }

  async pause(tenantId: string, campaignId: string) {
    await this.getCampaign(tenantId, campaignId);
    const result = await this.prisma.emailCampaign.updateMany({ where: { id: campaignId, tenantId, status: 'sending' }, data: { status: 'paused' } });
    if (result.count !== 1) throw new BadRequestException('only a sending campaign can be paused');
    return this.getCampaign(tenantId, campaignId);
  }
}

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
}
