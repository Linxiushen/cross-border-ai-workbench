import { Global, Module } from '@nestjs/common';
import { JobQueueService } from './job-queue.service';
import { QueueController } from './queue.controller';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [QueueController],
  providers: [JobQueueService, AdminGuard],
  exports: [JobQueueService],
})
export class QueueModule {}
