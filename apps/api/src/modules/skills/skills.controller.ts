import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { SkillsService } from './skills.service';
import { RunSkillDto, SkillReadinessQueryDto } from './dto/run-skill.dto';

/**
 * Skills 库。列出全部技能（含预留位）、取详情、运行某个技能。tenantId/userId 取自 JWT。
 */
@ApiTags('skills')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('skills')
export class SkillsController {
  constructor(private readonly svc: SkillsService) {}

  @Get()
  @ApiOperation({ summary: '列出全部技能（含预留位）' })
  list(@CurrentUser() user: AuthUser) {
    return this.svc.list(user.tenantId);
  }

  @Get(':key')
  @ApiOperation({ summary: '技能详情' })
  get(@CurrentUser() user: AuthUser, @Param('key') key: string, @Query() query: SkillReadinessQueryDto) {
    return this.svc.get(user.tenantId, key, query);
  }

  @Post(':key/run')
  @ApiOperation({ summary: '运行一个技能（预留位会明确返回未配置）' })
  async run(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() dto: RunSkillDto, @Res({ passthrough: true }) res: Response) {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    res.once('close', abort);
    try {
      return await this.svc.run(user.tenantId, user.userId, key, dto.inputs ?? dto.input ?? '', {
        connectionId: dto.connectionId,
        modelId: dto.modelId,
        profileId: dto.profileId,
        signal: ctrl.signal,
      });
    } finally { res.off('close', abort); }
  }
}
