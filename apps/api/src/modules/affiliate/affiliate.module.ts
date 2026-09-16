import { Module } from '@nestjs/common';
import { AffiliateController } from './affiliate.controller';
import { AffiliateService } from './affiliate.service';
import { AdminGuard } from '../admin/admin.guard';

@Module({
  controllers: [AffiliateController],
  providers: [AffiliateService, AdminGuard],
  exports: [AffiliateService],
})
export class AffiliateModule {}
