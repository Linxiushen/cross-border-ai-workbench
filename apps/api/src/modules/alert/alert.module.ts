import { Global, Module } from '@nestjs/common';
import { AlertService } from './alert.service';
import { AlertAdminController } from './alert.controller';
import { AlertCron } from './alert.cron';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [AlertAdminController],
  providers: [AlertService, AlertCron, AdminGuard],
  exports: [AlertService],
})
export class AlertModule {}
