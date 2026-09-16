import { Global, Module } from '@nestjs/common';
import { DsarService } from './dsar.service';
import { RetentionService } from './retention.service';
import { AccessAuditService } from './access-audit.service';
import { ComplianceController, ConsentController } from './compliance.controller';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [ComplianceController, ConsentController],
  providers: [DsarService, RetentionService, AccessAuditService, AdminGuard],
  exports: [DsarService, RetentionService, AccessAuditService],
})
export class ComplianceModule {}
