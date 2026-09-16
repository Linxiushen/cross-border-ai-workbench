import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminGuard } from './admin.guard';
import { QuotaAdminController } from './quota-admin.controller';
import { ApiDocsJsonController } from './api-docs-json.controller';

@Module({
  controllers: [AdminController, QuotaAdminController, ApiDocsJsonController],
  providers: [AdminService, AdminGuard],
})
export class AdminModule {}
