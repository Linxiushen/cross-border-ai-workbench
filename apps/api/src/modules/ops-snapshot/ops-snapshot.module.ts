import { Global, Module } from '@nestjs/common';
import { OpsSnapshotController } from './ops-snapshot.controller';
import { SkuOpsSnapshotService } from './sku-ops-snapshot.service';

/**
 * 运营闭环数据接口模块。@Global 以便 MCP 工具(sku_ops_snapshot)可通过 ModuleRef 取到
 * SkuOpsSnapshotService(与 ProfitPulse 等同模式)。PrismaService 由全局 PrismaModule 提供。
 */
@Global()
@Module({
  controllers: [OpsSnapshotController],
  providers: [SkuOpsSnapshotService],
  exports: [SkuOpsSnapshotService],
})
export class OpsSnapshotModule {}
