import { Module } from '@nestjs/common';
import { MemoryController, MemoryAdminController } from './memory.controller';
import { MemoryTimelineController } from './timeline.controller';
import { MemoryConsolidatorService } from './memory-consolidator.service';
import { MemoryConsolidatorCron } from './memory-consolidator.cron';
import { AdminGuard } from '../admin/admin.guard';

@Module({
  // ⚠️ Timeline controller 必须在 MemoryController 之前注册，
  // 否则 /memory/timeline 会被 MemoryController 的 Delete(':id') / list 等通用路由匹配掉
  controllers: [MemoryTimelineController, MemoryController, MemoryAdminController],
  providers: [MemoryConsolidatorService, MemoryConsolidatorCron, AdminGuard],
  exports: [MemoryConsolidatorService],
})
export class MemoryModule {}
