import { Module } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma.module';
import { StructuredModule } from '../structured/structured.module';
import { ReviewMiningController } from './review-mining.controller';
import { ReviewMiningService } from './review-mining.service';

/**
 * ReviewMiningModule — 评论挖掘 / VOC pipeline.
 *
 * Pulls in StructuredOutputService for schema-locked LLM calls (sentiment / theme labeling /
 * narrative). PrismaService provides the Review / ReviewTheme / ReviewThemeReport persistence.
 * AmazonSpApi / RAG modules are referenced lazily via ModuleRef from the workflow action; we do
 * NOT import them here to avoid widening the dependency surface of this module.
 */
@Module({
  imports: [PrismaModule, StructuredModule],
  controllers: [ReviewMiningController],
  providers: [ReviewMiningService],
  exports: [ReviewMiningService],
})
export class ReviewMiningModule {}
