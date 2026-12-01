import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IngestionService } from './ingestion.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('ingestion')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('ingestion')
export class IngestionController {
  constructor(private readonly svc: IngestionService) {}

  /** Submit a URL for async fetch + parse + embed */
  @Post('url')
  ingestUrl(
    @CurrentUser() user: AuthUser,
    @Body() body: { url: string; title?: string; tags?: string[] },
  ) {
    return this.svc.createJob({
      tenantId: user.tenantId,
      userId: user.userId,
      source: 'url',
      uri: body.url,
      title: body.title,
      tags: body.tags,
    });
  }

  /** Submit raw HTML/text paste */
  @Post('html')
  ingestHtml(
    @CurrentUser() user: AuthUser,
    @Body() body: { html: string; title?: string; tags?: string[] },
  ) {
    return this.svc.createJob({
      tenantId: user.tenantId,
      userId: user.userId,
      source: 'html_paste',
      rawText: body.html,
      title: body.title,
      tags: body.tags,
    });
  }

  /** Submit an owned, confirmed PDF asset (bucket key or its stored URL). */
  @Post('pdf')
  ingestPdf(
    @CurrentUser() user: AuthUser,
    @Body() body: { s3Url: string; title?: string; tags?: string[] },
  ) {
    return this.svc.createJob({
      tenantId: user.tenantId,
      userId: user.userId,
      source: 'pdf_upload',
      uri: body.s3Url,
      title: body.title,
      tags: body.tags,
    });
  }

  @Get('jobs')
  list(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.svc.listJobs(user.tenantId, limit ? parseInt(limit, 10) : 50);
  }

  @Get('jobs/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.getJob(user.tenantId, id);
  }
}
