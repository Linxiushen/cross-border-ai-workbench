import { Global, Module } from '@nestjs/common';
import { RouterController, RouterAdminController } from './router.controller';
import { ModelRouterService } from './model-router.service';
import { RouterCron } from './router.cron';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [RouterController, RouterAdminController],
  providers: [ModelRouterService, RouterCron, AdminGuard],
  exports: [ModelRouterService],
})
export class RouterModule {}
