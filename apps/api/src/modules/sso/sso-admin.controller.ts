import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * SSO Admin Controller
 *
 * Admin-only CRUD on SsoConfigRow + a POST /sso/test stub for "test connection".
 *
 * Why both this and the existing SsoController?
 *   - SsoController handles end-user discovery + callbacks (public-ish).
 *   - This controller is the operator-facing admin surface; it requires AdminGuard
 *     because mis-configured SSO can lock an org out.
 *
 * The clientSecret stored here is treated as encrypted-at-rest by convention —
 * callers should run it through KMS before persisting. For now we store as-is
 * and redact in GET responses.
 */
class UpsertSsoDto {
  @IsString() @MaxLength(120) tenantId!: string;
  @IsString() @Matches(/^[a-z0-9.-]+\.[a-z]{2,}$/i) emailDomain!: string;
  @IsIn(['oidc']) protocol!: 'oidc';
  @IsOptional() @IsString() @MaxLength(500) issuerUrl?: string;
  @IsOptional() @IsString() @MaxLength(100000) metadataXml?: string;
  @IsOptional() @IsString() @MaxLength(200) clientId?: string;
  @IsOptional() @IsString() @MaxLength(2000) clientSecret?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() jitProvisioning?: boolean;
}

class UpdateSsoDto {
  @IsOptional() @IsString() @MaxLength(500) issuerUrl?: string;
  @IsOptional() @IsString() @MaxLength(100000) metadataXml?: string;
  @IsOptional() @IsString() @MaxLength(200) clientId?: string;
  @IsOptional() @IsString() @MaxLength(2000) clientSecret?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() jitProvisioning?: boolean;
}

class TestConnectionDto {
  @IsString() id!: string;
}

function redact(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    tenantId: row.tenantId,
    emailDomain: row.emailDomain,
    protocol: row.protocol,
    issuerUrl: row.issuerUrl ?? null,
    hasMetadataXml: !!row.metadataXml,
    metadataXmlLen: row.metadataXml?.length ?? 0,
    clientId: row.clientId ?? null,
    hasClientSecret: !!row.clientSecret,
    enabled: row.enabled,
    jitProvisioning: row.jitProvisioning,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@ApiTags('sso-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/sso')
export class SsoAdminController {
  constructor(private readonly prisma: PrismaService) {}

  /** List all SSO configs (admin sees all tenants). */
  @Get()
  async list() {
    const rows = await (this.prisma as any).ssoConfigRow.findMany({
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map(redact);
  }

  /** Single-row get by id. */
  @Get(':id')
  async getOne(@Param('id') id: string) {
    const row = await (this.prisma as any).ssoConfigRow.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('not found');
    return redact(row);
  }

  /** Upsert by email domain (idempotent). */
  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: UpsertSsoDto) {
    const data = {
      tenantId: dto.tenantId,
      emailDomain: dto.emailDomain.toLowerCase(),
      protocol: dto.protocol,
      issuerUrl: dto.issuerUrl,
      metadataXml: dto.metadataXml,
      clientId: dto.clientId,
      clientSecret: dto.clientSecret,
      enabled: dto.enabled ?? true,
      jitProvisioning: dto.jitProvisioning ?? true,
    };
    const row = await (this.prisma as any).ssoConfigRow.upsert({
      where: { emailDomain: data.emailDomain },
      create: data,
      update: data,
    });
    return redact(row);
  }

  /** Patch — only fields present are written; emailDomain/protocol/tenant immutable. */
  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateSsoDto) {
    const existing = await (this.prisma as any).ssoConfigRow.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('not found');
    if (existing.protocol === 'saml' && dto.enabled === true) {
      throw new BadRequestException('SAML login is not available');
    }
    const row = await (this.prisma as any).ssoConfigRow.update({
      where: { id },
      data: {
        issuerUrl: dto.issuerUrl ?? existing.issuerUrl,
        metadataXml: dto.metadataXml ?? existing.metadataXml,
        clientId: dto.clientId ?? existing.clientId,
        clientSecret: dto.clientSecret ?? existing.clientSecret,
        enabled: dto.enabled ?? existing.enabled,
        jitProvisioning: dto.jitProvisioning ?? existing.jitProvisioning,
      },
    });
    return redact(row);
  }

  /** Quick enable/disable toggle without a body. */
  @Put(':id/enable')
  async enable(@Param('id') id: string) {
    const existing = await (this.prisma as any).ssoConfigRow.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('not found');
    if (existing.protocol === 'saml') throw new BadRequestException('SAML login is not available');
    const row = await (this.prisma as any).ssoConfigRow.update({
      where: { id },
      data: { enabled: true },
    });
    return redact(row);
  }

  @Put(':id/disable')
  async disable(@Param('id') id: string) {
    const row = await (this.prisma as any).ssoConfigRow.update({
      where: { id },
      data: { enabled: false },
    });
    return redact(row);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await (this.prisma as any).ssoConfigRow.delete({ where: { id } });
    return { deleted: true };
  }

  /**
   * Test connection — stub.
   *
   * Real impl would:
   *   - For OIDC: hit the .well-known/openid-configuration on issuerUrl,
   *     verify discovery doc shape, optionally do a token introspection probe.
   *   - For SAML: parse metadataXml, validate signature/cert chain, check entityID.
   *
   * For now we return a structured "would-test" report so the admin UI can render
   * a green/yellow status without us needing to ship the OIDC client right away.
   */
  @Post('test')
  async test(@Body() dto: TestConnectionDto) {
    const row = await (this.prisma as any).ssoConfigRow.findUnique({ where: { id: dto.id } });
    if (!row) throw new NotFoundException('not found');

    const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
    checks.push({ name: 'config-exists', ok: true });
    checks.push({ name: 'enabled', ok: row.enabled, detail: row.enabled ? undefined : 'config is disabled' });

    if (row.protocol === 'oidc') {
      checks.push({ name: 'oidc-issuer-url-present', ok: !!row.issuerUrl });
      checks.push({ name: 'oidc-client-id-present', ok: !!row.clientId });
      checks.push({ name: 'oidc-client-secret-present', ok: !!row.clientSecret });
      checks.push({
        name: 'oidc-discovery-reachable',
        ok: false,
        detail: 'stub — wire in openid-client to actually fetch well-known config',
      });
    } else if (row.protocol === 'saml') {
      checks.push({ name: 'saml-metadata-present', ok: !!row.metadataXml });
      const looksLikeXml = !!row.metadataXml?.trim().startsWith('<');
      checks.push({ name: 'saml-metadata-looks-like-xml', ok: looksLikeXml });
      checks.push({
        name: 'saml-cert-parse',
        ok: false,
        detail: 'stub — wire in passport-saml metadata parser to validate certs',
      });
    }

    const overall = checks.every((c) => c.ok) ? 'ok' : checks.some((c) => c.ok) ? 'warn' : 'fail';
    return {
      id: row.id,
      protocol: row.protocol,
      emailDomain: row.emailDomain,
      overall,
      checks,
      testedAt: new Date().toISOString(),
    };
  }
}
