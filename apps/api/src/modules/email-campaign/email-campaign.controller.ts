import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CampaignService } from './campaign.service';
import { SegmentService } from './segment.service';
import { ContactService } from './contact.service';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

// 1x1 透明 GIF
const TRACKING_PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

@ApiTags('email-campaign')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('email')
export class EmailCampaignController {
  constructor(
    private readonly campaigns: CampaignService,
    private readonly segments: SegmentService,
    private readonly contacts: ContactService,
    private readonly prisma: PrismaService,
  ) {}

  // ─── Contacts ───

  @Get('contacts')
  listContacts(@CurrentUser() user: AuthUser, @Query('tag') tag?: string, @Query('search') search?: string, @Query('limit') limit?: string) {
    return this.contacts.list(user.tenantId, { tag, search, limit: limit ? parseInt(limit, 10) : 100 });
  }

  @Get('contacts/stats')
  contactStats(@CurrentUser() user: AuthUser) {
    return this.contacts.stats(user.tenantId);
  }

  @Post('contacts')
  upsertContact(@CurrentUser() user: AuthUser, @Body() body: any) {
    return this.contacts.upsert({ email: body.email, firstName: body.firstName, lastName: body.lastName, tags: body.tags, attributes: body.attributes, source: body.source, tenantId: user.tenantId });
  }

  @Post('contacts/import')
  bulkImport(@CurrentUser() user: AuthUser, @Body() body: { rows: any[] }) {
    return this.contacts.bulkImport(user.tenantId, body.rows ?? []);
  }

  @Post('contacts/sync-amazon/:accountId')
  syncAmazon(@CurrentUser() user: AuthUser, @Param('accountId') accountId: string) {
    return this.contacts.syncFromAmazonOrders(user.tenantId, accountId);
  }

  // ─── Segments ───

  @Get('segments')
  listSegments(@CurrentUser() user: AuthUser) {
    return this.prisma.emailSegment.findMany({ where: { tenantId: user.tenantId }, orderBy: { updatedAt: 'desc' } });
  }

  @Post('segments')
  createSegment(@CurrentUser() user: AuthUser, @Body() body: { name: string; description?: string; filter: any }) {
    return this.prisma.emailSegment.create({
      data: { tenantId: user.tenantId, name: body.name, description: body.description, filter: body.filter ?? {} },
    });
  }

  @Post('segments/:id/count')
  countSegment(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.segments.countSegment(user.tenantId, id).then((count) => ({ count }));
  }

  @Post('segments/:id/preview')
  async previewSegment(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const seg = await this.prisma.emailSegment.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!seg) return { contacts: [] };
    const contacts = await this.segments.resolveContacts(user.tenantId, seg.filter, 20);
    return { contacts };
  }

  // ─── Templates ───

  @Get('templates')
  listTemplates(@CurrentUser() user: AuthUser) {
    return this.campaigns.listTemplates(user.tenantId);
  }

  @Post('templates')
  upsertTemplate(@CurrentUser() user: AuthUser, @Body() body: any) {
    return this.campaigns.upsertTemplate({ id: body.id, name: body.name, subject: body.subject, bodyHtml: body.bodyHtml, bodyText: body.bodyText, tenantId: user.tenantId });
  }

  // ─── Campaigns ───

  @Get('campaigns')
  listCampaigns(@CurrentUser() user: AuthUser) {
    return this.campaigns.listCampaigns(user.tenantId);
  }

  @Get('campaigns/:id')
  getCampaign(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.campaigns.getCampaign(user.tenantId, id);
  }

  @Post('campaigns')
  createCampaign(@CurrentUser() user: AuthUser, @Body() body: any) {
    return this.campaigns.createCampaign({
      name: body.name, templateId: body.templateId, segmentId: body.segmentId,
      subject: body.subject, fromName: body.fromName, fromEmail: body.fromEmail,
      tenantId: user.tenantId,
      scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : undefined,
    });
  }

  @Post('campaigns/:id/launch')
  launch(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.campaigns.launch(user.tenantId, id);
  }

  @Post('campaigns/:id/pause')
  pauseCampaign(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.campaigns.pause(user.tenantId, id);
  }
}

/**
 * 公开 tracking 端点（无 auth）—— pixel / click / unsubscribe.
 */
@ApiTags('email-tracking')
@Controller('email')
export class EmailTrackingController {
  constructor(private readonly campaigns: CampaignService) {}

  @Get('track/open/:trackingId')
  async open(@Param('trackingId') trackingId: string, @Res() res: Response) {
    await this.campaigns.trackOpen(trackingId).catch(() => {});
    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.end(TRACKING_PIXEL);
  }

  @Get('track/click/:trackingId')
  async click(@Param('trackingId') trackingId: string, @Query('u') url: string, @Res() res: Response) {
    await this.campaigns.trackClick(trackingId).catch(() => {});
    // 防 open redirect: 只允许 http(s)
    const safe = url && /^https?:\/\//.test(url) ? url : (process.env.WEB_BASE_URL || 'http://localhost:3000');
    res.redirect(302, safe);
  }

  @Get('unsubscribe/:trackingId')
  async unsubscribe(@Param('trackingId') trackingId: string, @Res() res: Response) {
    await this.campaigns.unsubscribe(trackingId).catch(() => {});
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<html><body style="font-family:sans-serif;text-align:center;padding:60px"><h2>已退订</h2><p>你不会再收到此类邮件。</p></body></html>');
  }
}
