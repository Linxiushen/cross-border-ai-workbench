import { Module } from '@nestjs/common';
import { ToolCatalogController } from './tool-catalog.controller';
import { ToolCatalogService } from './tool-catalog.service';
import { AdminGuard } from '../admin/admin.guard';

/**
 * ToolCatalogModule — read-only browse + admin-only invoker over MCPRegistry.
 *
 * MCPRegistry 由 @Global() MCPModule 提供，所以不需要 imports.
 * AdminGuard 在这里再注册一次以便 controller 引用（DI 找不到时 fallback）.
 */
@Module({
  controllers: [ToolCatalogController],
  providers: [ToolCatalogService, AdminGuard],
  exports: [ToolCatalogService],
})
export class ToolCatalogModule {}
