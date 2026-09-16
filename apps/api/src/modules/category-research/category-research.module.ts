import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { CategoryResearchController } from './category-research.controller';
import { CategoryResearchService } from './category-research.service';
import { CategoryResearchMergeService } from './category-research.merge.service';
import { CategoryResearchEnrichmentService } from './category-research.enrichment.service';
import { CategoryResearchAnalysisService } from './category-research.analysis.service';
import { CATEGORY_DATA_SOURCE, SellerSpriteSource } from './sources/category-data-source';

/**
 * 品类调研模块。PrismaService(@Global)、BrowserSessionService(@Global BrowserModule)
 * 自动可注入,无需 imports。
 *
 * 数据源通过 CATEGORY_DATA_SOURCE token 绑定 —— 现在指向 SellerSpriteSource(预留 stub)。
 * 接入卖家精灵 API/MCP 后,只改这一处 provider(或在 SellerSpriteSource 里填实现)即可。
 */
@Module({
  imports: [BillingModule],
  controllers: [CategoryResearchController],
  providers: [
    CategoryResearchService,
    CategoryResearchMergeService,
    CategoryResearchEnrichmentService,
    CategoryResearchAnalysisService,
    SellerSpriteSource,
    { provide: CATEGORY_DATA_SOURCE, useExisting: SellerSpriteSource },
  ],
  exports: [CategoryResearchService],
})
export class CategoryResearchModule {}
