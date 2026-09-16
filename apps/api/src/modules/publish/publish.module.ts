import { Module } from '@nestjs/common';
import { PublishService } from './publish.service';
import { PublishController } from './publish.controller';
import { AmazonAdapter } from './adapters/amazon.adapter';
import { ShopifyAdapter } from './adapters/shopify.adapter';
import { TikTokAdapter } from './adapters/tiktok.adapter';

@Module({
  controllers: [PublishController],
  providers: [PublishService, AmazonAdapter, ShopifyAdapter, TikTokAdapter],
  exports: [PublishService],
})
export class PublishModule {}
