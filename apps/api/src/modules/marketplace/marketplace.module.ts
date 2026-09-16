import { Module } from '@nestjs/common';
import { MarketplaceController } from './marketplace.controller';
import { MarketplaceService } from './marketplace.service';

/**
 * Marketplace —— 让租户把自家的 workflow / prompt / custom-mcp 工具发到一个
 * 站内可见的"画廊"，其它租户能 install 到自己的 workspace。
 *
 * 设计上故意不区分"公开/private to org"，所有 published listing 对所有租户可见；
 * 后续要做 gating 直接给 MarketplaceListing 加 visibility 列即可。
 */
@Module({
  controllers: [MarketplaceController],
  providers: [MarketplaceService],
  exports: [MarketplaceService],
})
export class MarketplaceModule {}
