import { Module } from '@nestjs/common';
import { KeywordIntelController } from './keyword-intel.controller';
import { KeywordIntelService } from './keyword-intel.service';
import { StructuredModule } from '../structured/structured.module';
import { EmbeddingModule } from '../embedding/embedding.module';

/**
 * KeywordIntelModule — 关键词情报（Reverse-ASIN + Rank Tracker + Seed Expander）
 *
 * 三件套合一：
 *   1. Reverse-ASIN — 从竞品 ASIN 反向挖出它们正在拿流量的关键词
 *   2. Rank Tracker — 对自己 ASIN 在指定关键词下的排名按 cron 抓快照
 *   3. Seed Expander — LLM 把种子词扩成主题化的长尾词，按向量聚类
 */
@Module({
  imports: [StructuredModule, EmbeddingModule],
  controllers: [KeywordIntelController],
  providers: [KeywordIntelService],
  exports: [KeywordIntelService],
})
export class KeywordIntelModule {}
