import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditExplorerService, ExplorerFilters } from './audit-explorer.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';

/**
 * AuditExplorerController — admin-only.
 *
 * Routes (all under /admin/audit):
 *   GET /admin/audit/stats?days=7       → counts per action (LIST BEFORE /:id)
 *   GET /admin/audit/export?format=csv  → CSV stream  (LIST BEFORE /:id)
 *   GET /admin/audit                    → paginated list
 *   GET /admin/audit/:id                → single event detail
 *
 * Order matters: /stats and /export are declared BEFORE the parameterized
 * /:id route so Nest's path matcher routes correctly.
 */
@ApiTags('admin-audit')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/audit')
export class AuditExplorerController {
  constructor(private readonly explorer: AuditExplorerService) {}

  // ──────────────────────── concrete sub-routes FIRST ────────────────────────

  @Get('stats')
  @ApiOperation({ summary: 'Action counts grouped by action over the last N days' })
  async stats(@Query('days') days?: string) {
    const n = parseInt(days ?? '7', 10);
    if (Number.isNaN(n)) throw new BadRequestException('days must be a number');
    const rows = await this.explorer.stats(n);
    return { days: n, total: rows.reduce((s, r) => s + r.count, 0), rows };
  }

  @Get('export')
  @ApiOperation({ summary: 'Stream filtered audit log rows as CSV' })
  async export(
    @Res() res: Response,
    @Query('format') format?: string,
    @Query('actor') actor?: string,
    @Query('action') action?: string,
    @Query('resource') resource?: string,
    @Query('since') since?: string,
    @Query('until') until?: string,
  ) {
    if (format && format !== 'csv') {
      throw new BadRequestException('only format=csv is supported');
    }
    const filters = await this.parseFilters({
      actor, action, resource, since, until,
    });
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `audit-log-${ts}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');

    const stream = this.explorer.csvStream(filters);
    stream.on('error', () => {
      // Stream pushed `null` on error; just end response.
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
  }

  // ──────────────────────── parameterized routes ────────────────────────

  @Get(':id')
  @ApiOperation({ summary: 'Get a single audit event by id (BigInt as string)' })
  async getOne(@Param('id') id: string) {
    let big: bigint;
    try {
      big = BigInt(id);
    } catch {
      throw new BadRequestException('id must be a numeric string');
    }
    const row = await this.explorer.getById(big);
    return { event: row };
  }

  // ──────────────────────── list (root) ────────────────────────

  @Get()
  @ApiOperation({ summary: 'Paginated list of audit events across all tenants' })
  async list(
    @Query('actor') actor?: string,
    @Query('action') action?: string,
    @Query('resource') resource?: string,
    @Query('resourceId') resourceId?: string,
    @Query('status') status?: string,
    @Query('since') since?: string,
    @Query('until') until?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
    @Query('tenantId') tenantId?: string,
  ) {
    const filters = await this.parseFilters({
      actor, action, resource, resourceId, status, since, until, limit, cursor, tenantId,
    });
    return this.explorer.list(filters);
  }

  // ──────────────────────── helpers ────────────────────────

  /**
   * Translate query-string filters into a typed ExplorerFilters.
   * Treats `actor` as an email when it contains '@', otherwise as a userId.
   * Returns no-match-userId sentinel if the email is unknown — that way the
   * UI distinguishes "no match" from "no filter".
   */
  private async parseFilters(q: {
    actor?: string;
    action?: string;
    resource?: string;
    resourceId?: string;
    status?: string;
    since?: string;
    until?: string;
    limit?: string;
    cursor?: string;
    tenantId?: string;
  }): Promise<ExplorerFilters> {
    const f: ExplorerFilters = {};

    if (q.actor) {
      if (q.actor.includes('@')) {
        const resolved = await this.explorer.resolveActorEmail(q.actor.trim());
        // sentinel — no rows will ever match this userId
        f.actor = resolved ?? '00000000-0000-0000-0000-000000000000';
      } else {
        f.actor = q.actor.trim();
      }
    }
    if (q.action) f.action = q.action.trim();
    if (q.resource) f.resource = q.resource.trim();
    if (q.resourceId) f.resourceId = q.resourceId.trim();
    if (q.status) {
      const n = parseInt(q.status, 10);
      if (!Number.isNaN(n)) f.status = n;
    }
    if (q.since) {
      const d = new Date(q.since);
      if (!isNaN(d.getTime())) f.since = d;
    }
    if (q.until) {
      const d = new Date(q.until);
      if (!isNaN(d.getTime())) f.until = d;
    }
    if (q.limit) {
      const n = parseInt(q.limit, 10);
      if (!Number.isNaN(n)) f.limit = n;
    }
    if (q.cursor) {
      try {
        f.cursor = BigInt(q.cursor);
      } catch {
        throw new BadRequestException('cursor must be a numeric string');
      }
    }
    if (q.tenantId) f.tenantId = q.tenantId.trim();
    return f;
  }
}
