import { Global, Module } from '@nestjs/common';
import { FeatureFlagService } from './feature-flag.service';
import { FeatureFlagController, FeatureFlagAdminController } from './feature-flag.controller';
import { FlagCron } from './flag.cron';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [FeatureFlagController, FeatureFlagAdminController],
  providers: [FeatureFlagService, FlagCron, AdminGuard],
  exports: [FeatureFlagService, FlagCron],
})
export class FlagModule {}
