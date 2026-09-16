import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, ArrayMaxSize, ArrayMinSize, IsString, MaxLength, MinLength } from 'class-validator';
import { ArenaService } from './arena.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * /benchmark/arena routes —— head-to-head model comparison.
 *
 * Note: 路由顺序很重要。`/runs` 列表必须声明在 `/runs/:id` 之前，否则
 * 在某些路由匹配实现里 list 会被吞掉。NestJS 用方法装饰器，安全没问题，
 * 但为了和团队约定保持一致，仍按 specific-before-catchall 顺序排列。
 */

class RunArenaDto {
  @IsString()
  @MinLength(2)
  @MaxLength(4000)
  task!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @IsString({ each: true })
  models!: string[];
}

@ApiTags('benchmark-arena')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('benchmark/arena')
export class ArenaController {
  constructor(private readonly arena: ArenaService) {}

  @Get('models')
  @ApiOperation({ summary: 'List models available in the arena' })
  models() {
    return this.arena.listModels();
  }

  @Get('runs')
  @ApiOperation({ summary: 'List recent arena runs for current tenant' })
  list(@CurrentUser() user: AuthUser) {
    return this.arena.list(user.tenantId);
  }

  @Get('runs/:id')
  @ApiOperation({ summary: 'Get one arena run with all variant results' })
  detail(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.arena.detail(user.tenantId, id);
  }

  @Post('run')
  @ApiOperation({ summary: 'Run a task against multiple models head-to-head' })
  run(@CurrentUser() user: AuthUser, @Body() dto: RunArenaDto) {
    return this.arena.run({
      tenantId: user.tenantId,
      userId: user.userId,
      task: dto.task,
      models: dto.models,
    });
  }
}
