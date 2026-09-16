import { Module } from '@nestjs/common';
import { OpsDigestService } from './ops-digest.service';
import { OpsDigestCron } from './ops-digest.cron';
import { OpsDigestController } from './ops-digest.controller';
import { AdminGuard } from '../admin/admin.guard';

@Module({
  controllers: [OpsDigestController],
  providers: [OpsDigestService, OpsDigestCron, AdminGuard],
  exports: [OpsDigestService],
})
export class OpsDigestModule {}
