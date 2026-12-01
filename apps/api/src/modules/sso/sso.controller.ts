import { Body, Controller, Get, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString } from 'class-validator';
import { SsoService } from './sso.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class UpsertIdpDto {
  @IsIn(['oidc']) type!: 'oidc';
  @IsString() emailDomain!: string;
  @IsOptional() @IsString() issuer?: string;
  @IsOptional() @IsString() clientId?: string;
  @IsOptional() @IsString() clientSecret?: string;
  @IsOptional() @IsString() entryPoint?: string;
  @IsOptional() @IsString() cert?: string;
}

class MockCallbackDto {
  @IsEmail() email!: string;
  @IsOptional() @IsString() displayName?: string;
}

@ApiTags('sso')
@Controller('sso')
export class SsoController {
  constructor(private readonly sso: SsoService) {}

  @Get('discover')
  discover(@Query('email') email: string) {
    return this.sso.discover(email);
  }

  /** 真实 OIDC 回调：IdP 带 code+state 跳回这里 → 验签换 token → 302 跳回 web（token 走 URL fragment）。 */
  @Get('oidc/callback')
  @ApiOperation({ summary: 'OIDC 授权码回调（IdP 重定向到此）' })
  async oidcCallback(@Query() query: Record<string, string>, @Res() res: Response) {
    const webBase = (process.env.WEB_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
    try {
      const { redirectTo } = await this.sso.completeOidc(query);
      return res.redirect(redirectTo);
    } catch (e: any) {
      return res.redirect(`${webBase}/login?sso_error=${encodeURIComponent(String(e?.message ?? 'SSO 登录失败').slice(0, 200))}`);
    }
  }

  /** 生产：把这个改成完整 OIDC code → token → user 流程 */
  @Post('dev-mock-callback')
  devCallback(@Body() dto: MockCallbackDto) {
    return this.sso.devMockCallback(dto.email, dto.displayName);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('idps')
  listIdps(@CurrentUser() user: AuthUser) {
    return this.sso.listIdps(user.tenantId);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('idps')
  upsertIdp(@CurrentUser() user: AuthUser, @Body() dto: UpsertIdpDto) {
    return this.sso.upsertIdp({ type: dto.type, emailDomain: dto.emailDomain, issuer: dto.issuer, clientId: dto.clientId, clientSecret: dto.clientSecret, entryPoint: dto.entryPoint, cert: dto.cert, tenantId: user.tenantId }, user.userId);
  }
}
