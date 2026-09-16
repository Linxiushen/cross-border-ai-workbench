import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * Branding Self-Serve
 *
 * Tenant-scoped branding self-service surface. Lives alongside BrandingController
 * (which exposes the legacy /branding/mine, /branding/public endpoints used by
 * the existing settings page and the public custom-domain reverse lookup).
 *
 * This new controller is mounted at /branding (no /mine suffix) and uses the
 * "marketing-friendly" key names (logo / primary / accent / emailFrom)
 * requested by product. Internally everything goes to the same TenantTheme
 * row keyed by tenantId; the two controllers stay in sync because they read
 * and write the same model.
 */
class BrandingSelfDto {
  @IsOptional() @IsString() @MaxLength(2000) logo?: string;            // logoUrl
  @IsOptional() @IsString() @MaxLength(2000) favicon?: string;         // faviconUrl
  @IsOptional() @IsString() @Matches(/^#[0-9a-fA-F]{6}$/) primary?: string;
  @IsOptional() @IsString() @Matches(/^#[0-9a-fA-F]{6}$/) accent?: string;
  @IsOptional() @IsString() @MaxLength(120) emailFrom?: string;
  @IsOptional() @IsString() @MaxLength(255) customDomain?: string;
  @IsOptional() @IsString() @MaxLength(60) brandName?: string;
  @IsOptional() @IsString() @MaxLength(120) tagline?: string;
}

@ApiTags('branding-self')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('branding-self')
export class BrandingSelfController {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /branding-self — return the current tenant's full branding doc. */
  @Get()
  async getMine(@CurrentUser() user: AuthUser) {
    const row = await this.prisma.tenantTheme.findUnique({
      where: { tenantId: user.tenantId },
    });
    return this.toDto(row, user.tenantId);
  }

  /** PUT /branding-self — partial update; only present fields are written. */
  @Put()
  async putMine(@CurrentUser() user: AuthUser, @Body() dto: BrandingSelfDto) {
    // Map "marketing" key names → schema field names.
    const patch: any = {};
    if (dto.logo !== undefined) patch.logoUrl = dto.logo;
    if (dto.favicon !== undefined) patch.faviconUrl = dto.favicon;
    if (dto.primary !== undefined) patch.brandColor = dto.primary;
    if (dto.accent !== undefined) patch.accentColor = dto.accent;
    if (dto.emailFrom !== undefined) patch.emailFromName = dto.emailFrom;
    if (dto.customDomain !== undefined) patch.customDomain = dto.customDomain || null;
    if (dto.brandName !== undefined) patch.brandName = dto.brandName;
    if (dto.tagline !== undefined) patch.tagline = dto.tagline;

    const row = await this.prisma.tenantTheme.upsert({
      where: { tenantId: user.tenantId },
      create: {
        tenantId: user.tenantId,
        brandName: patch.brandName ?? 'My Brand',
        ...patch,
      },
      update: patch,
    });
    return this.toDto(row, user.tenantId);
  }

  private toDto(row: any, tenantId: string) {
    if (!row) {
      return {
        tenantId,
        logo: null,
        favicon: null,
        primary: '#CC785C',
        accent: null,
        emailFrom: null,
        customDomain: null,
        brandName: 'My Brand',
        tagline: null,
        defaultLocale: 'zh',
        isDefault: true,
      };
    }
    return {
      tenantId: row.tenantId,
      logo: row.logoUrl ?? null,
      favicon: row.faviconUrl ?? null,
      primary: row.brandColor,
      accent: row.accentColor ?? null,
      emailFrom: row.emailFromName ?? null,
      customDomain: row.customDomain ?? null,
      brandName: row.brandName,
      tagline: row.tagline ?? null,
      defaultLocale: row.defaultLocale ?? 'zh',
      isDefault: false,
    };
  }
}
