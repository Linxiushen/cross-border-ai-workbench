import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JobQueueService } from './job-queue.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { positiveBigInt } from '../../common/positive-bigint';

@ApiTags('queue')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/queue')
export class QueueController {
  constructor(private readonly q: JobQueueService) {}

  @Get('stats')
  async stats() {
    return { stats: await this.q.stats() };
  }

  @Get('dead')
  async dead() {
    const rows = await this.q.listDead();
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }

  @Post('reclaim-stuck')
  async reclaim() {
    return { reclaimed: await this.q.reclaimStuck() };
  }

  @Post('purge-old')
  async purge() {
    return { purged: await this.q.purgeOld() };
  }

  // 单条 replay
  @Post('replay/:id')
  async replay(@Param('id') id: string) {
    return this.q.replay(positiveBigInt(id));
  }

  // 批量 replay 整个 queue 的死信
  @Post('replay-dead')
  async replayDead(@Query('queue') queue: string) {
    return { replayed: await this.q.replayDeadInQueue(queue) };
  }
}
