import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { DsarService } from './dsar.service';
import { RetentionService } from './retention.service';
import { AccessAuditService } from './access-audit.service';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { CreateDsarRequestDto, RejectDsarRequestDto } from './dto/dsar.dto';
import { UpsertRetentionPolicyDto } from './dto/retention-policy.dto';

@ApiTags('compliance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/compliance')
export class ComplianceController {
  constructor(
    private readonly dsar: DsarService,
    private readonly retention: RetentionService,
    private readonly audit: AccessAuditService,
    private readonly prisma: PrismaService,
  ) {}

  // ─── DSAR ───

  @Get('dsar')
  listDsar(@CurrentUser() user: AuthUser) {
    return this.dsar.list(user.tenantId);
  }

  @Get('dsar/overdue')
  overdueDsar(@CurrentUser() user: AuthUser) {
    return this.dsar.overdue(user.tenantId);
  }

  @Post('dsar')
  createDsar(@CurrentUser() user: AuthUser, @Body() body: CreateDsarRequestDto) {
    return this.dsar.create({
      tenantId: user.tenantId,
      requestedBy: user.userId,
      subjectEmail: body.subjectEmail,
      type: body.type,
      reason: body.reason,
    });
  }

  @Post('dsar/:id/process-export')
  processExport(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.dsar.processExport(user.tenantId, id);
  }

  @Post('dsar/:id/process-delete')
  processDelete(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.dsar.processDelete(user.tenantId, id);
  }

  @Post('dsar/:id/reject')
  rejectDsar(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RejectDsarRequestDto,
  ) {
    return this.dsar.reject(user.tenantId, id, body.reason);
  }

  // ─── Retention ───

  @Get('retention/data-types')
  dataTypes() {
    return { dataTypes: this.retention.supportedDataTypes() };
  }

  @Get('retention')
  listPolicies(@CurrentUser() user: AuthUser) {
    return this.retention.list(user.tenantId);
  }

  @Post('retention')
  upsertPolicy(@CurrentUser() user: AuthUser, @Body() body: UpsertRetentionPolicyDto) {
    return this.retention.upsertPolicy({
      tenantId: user.tenantId,
      dataType: body.dataType,
      retentionDays: body.retentionDays,
      enabled: body.enabled,
    });
  }

  @Post('retention/:id/run')
  runPolicy(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.retention.runPolicy(user.tenantId, id);
  }

  // ─── Access audit ───

  @Get('access-audit')
  queryAudit(
    @CurrentUser() user: AuthUser,
    @Query('resourceType') resourceType?: string,
    @Query('action') action?: string,
    @Query('limit') limit?: string,
  ) {
    return this.audit.query(user.tenantId, { resourceType, action, limit: limit ? parseInt(limit, 10) : 100 });
  }

  @Get('access-audit/stats')
  auditStats(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.audit.stats(user.tenantId, days ? parseInt(days, 10) : 30);
  }

  // ─── Consent ───

  @Get('consent')
  listConsent(@CurrentUser() user: AuthUser, @Query('type') type?: string) {
    return this.prisma.consentRecord.findMany({
      where: { tenantId: user.tenantId, ...(type ? { consentType: type } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  // ─── Compliance overview (dashboard) ───

  @Get('overview')
  async overview(@CurrentUser() user: AuthUser) {
    const [dsarOpen, dsarOverdue, policies, auditStats] = await Promise.all([
      this.prisma.complianceDsarRequest.count({ where: { tenantId: user.tenantId, status: { notIn: ['completed', 'rejected'] } } }),
      this.dsar.overdue(user.tenantId),
      this.retention.list(user.tenantId),
      this.audit.stats(user.tenantId, 30),
    ]);
    return {
      dsarOpen,
      dsarOverdue: dsarOverdue.length,
      retentionPoliciesActive: policies.filter((p) => p.enabled).length,
      auditEventsLast30d: auditStats.byAction.reduce((s, a) => s + a.count, 0),
    };
  }
}

/** 公开同意记录端点（注册/cookie banner 时调用，无需 admin） */
@ApiTags('consent')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('consent')
export class ConsentController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  record(@CurrentUser() user: AuthUser, @Req() req: Request, @Body() body: { consentType: string; granted: boolean; version: string }) {
    return this.prisma.consentRecord.create({
      data: {
        tenantId: user.tenantId,
        userId: user.userId,
        email: user.email,
        consentType: body.consentType,
        granted: body.granted,
        version: body.version,
        ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0] ?? req.socket?.remoteAddress ?? null,
      },
    });
  }
}
