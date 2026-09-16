import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { SkillsService } from './skills.service';
import { RunSkillDto } from './dto/run-skill.dto';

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
  list() {
    return this.svc.list();
  }

  @Get(':key')
  @ApiOperation({ summary: '技能详情' })
  get(@Param('key') key: string) {
    return this.svc.get(key);
  }

  @Post(':key/run')
  @ApiOperation({ summary: '运行一个技能（预留位会明确返回未配置）' })
  run(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() dto: RunSkillDto) {
    return this.svc.run(user.tenantId, user.userId, key, dto.input ?? '');
  }
}
