import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ToolCacheService } from './tool-cache.service';
import { JwtAuthGuard } from '../modules/auth/jwt-auth.guard';
import { AdminGuard } from '../modules/admin/admin.guard';

@ApiTags('tool-cache-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/tool-cache')
export class ToolCacheAdminController {
  constructor(private readonly cache: ToolCacheService) {}

  @Get('report')
  report(@Query('days') days?: string) {
    return this.cache.report(days ? parseInt(days, 10) : 7);
  }

  @Post('purge-expired')
  purge() {
    return this.cache.purgeExpired();
  }

  @Post('invalidate')
  invalidate(@Body() body: { tenantId?: string; toolName?: string }) {
    return this.cache.invalidate(body);
  }
}
