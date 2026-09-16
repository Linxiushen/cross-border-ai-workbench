import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString } from 'class-validator';
import { BenchmarkService } from './benchmark.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class RunDto {
  @IsString() taskId!: string;
}

@ApiTags('benchmark')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('benchmark')
export class BenchmarkController {
  constructor(private readonly bench: BenchmarkService) {}

  @Get('tasks')
  tasks() {
    return this.bench.listTasks();
  }

  @Get('runs')
  list(@CurrentUser() user: AuthUser) {
    return this.bench.list(user.tenantId);
  }

  @Get('leaderboard')
  leaderboard(@CurrentUser() user: AuthUser) {
    return this.bench.leaderboard(user.tenantId);
  }

  @Post('run')
  run(@CurrentUser() user: AuthUser, @Body() dto: RunDto) {
    return this.bench.run({ tenantId: user.tenantId, userId: user.userId, taskId: dto.taskId });
  }
}
