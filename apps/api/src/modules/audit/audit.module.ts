import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditExplorerController } from './audit-explorer.controller';
import { AuditExplorerService } from './audit-explorer.service';

@Global()
@Module({
  controllers: [AuditController, AuditExplorerController],
  providers: [AuditService, AuditInterceptor, AuditExplorerService],
  exports: [AuditService, AuditInterceptor, AuditExplorerService],
})
export class AuditModule {}
