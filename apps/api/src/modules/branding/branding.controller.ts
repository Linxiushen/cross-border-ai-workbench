import { Body, Controller, Get, Headers, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class UpdateThemeDto {
  @IsString() @MaxLength(60) brandName!: string;
  @IsOptional() @IsString() @MaxLength(120) tagline?: string;
  @IsOptional() @IsString() logoUrl?: string;
  @IsOptional() @IsString() @Matches(/^#[0-9a-fA-F]{6}$/) brandColor?: string;
  @IsOptional() @IsString() @Matches(/^#[0-9a-fA-F]{6}$/) brandColorDark?: string;
  @IsOptional() @IsString() customDomain?: string;
  @IsOptional() @IsString() defaultLocale?: string;
}

const DEFAULT_THEME = {
  brandName: 'Neptune.AI',
  tagline: '让全球生意，变得更简单。',
  brandColor: '#CC785C',
  brandColorDark: '#B5532F',
  defaultLocale: 'zh',
};

@ApiTags('branding')
@Controller('branding')
export class BrandingController {
  constructor(private readonly prisma: PrismaService) {}

  /** 公开端点：用 host header 反查租户主题（白标自定义域名场景） */
  @Get('public')
  async publicTheme(@Headers('host') host?: string) {
    if (host) {
      const t = await this.prisma.tenantTheme.findUnique({ where: { customDomain: host } });
      if (t) return this.toDto(t);
    }
    return DEFAULT_THEME;
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('mine')
  async mine(@CurrentUser() user: AuthUser) {
    const t = await this.prisma.tenantTheme.findUnique({ where: { tenantId: user.tenantId } });
    return t ? this.toDto(t) : { ...DEFAULT_THEME, isDefault: true };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Put('mine')
  async update(@CurrentUser() user: AuthUser, @Body() dto: UpdateThemeDto) {
    const t = await this.prisma.tenantTheme.upsert({
      where: { tenantId: user.tenantId },
      create: { tenantId: user.tenantId, ...dto },
      update: dto,
    });
    return this.toDto(t);
  }

  private toDto(t: any) {
    return {
      brand: t.brandName,
      tagline: t.tagline,
      logoUrl: t.logoUrl,
      brandColor: t.brandColor,
      brandColorDark: t.brandColorDark ?? t.brandColor,
      customDomain: t.customDomain,
      defaultLocale: t.defaultLocale,
    };
  }
}
