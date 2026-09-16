import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { PromptService } from './prompt.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';

@ApiTags('prompt-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/prompts')
export class PromptAdminController {
  constructor(private readonly prompts: PromptService) {}

  @Get()
  list(@Query('key') key?: string) {
    return this.prompts.list(key);
  }

  @Post()
  create(
    @Req() req: Request,
    @Body() body: { key: string; body: string; description?: string },
  ) {
    const user: any = (req as any).user ?? {};
    return this.prompts.createVersion({
      key: body.key,
      body: body.body,
      description: body.description,
      createdBy: user.userId,
    });
  }

  /** 把指定 id 提升为 active —— 旧的 active 自动 archive */
  @Post(':id/promote')
  promote(@Param('id') id: string) {
    return this.prompts.promoteToActive(id);
  }

  /** 把指定 id 设为 canary，pct 0..100 */
  @Post(':id/canary')
  setCanary(@Param('id') id: string, @Body() body: { pct: number }) {
    return this.prompts.setCanary(id, body.pct);
  }

  @Post(':id/archive')
  archive(@Param('id') id: string) {
    return this.prompts.archive(id);
  }

  @Post('invalidate')
  invalidate(@Body() body: { key?: string }) {
    this.prompts.invalidate(body.key);
    return { ok: true };
  }
}
