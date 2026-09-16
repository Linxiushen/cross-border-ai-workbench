import { Module } from '@nestjs/common';
import { ListingStudioController } from './listing-studio.controller';
import { ListingStudioService } from './listing-studio.service';

/**
 * ListingStudioModule — AI Listing 工作室
 *
 * Adopts the orphan Listing + ListingVersion models and adds:
 *   - ListingDraft (work-in-progress entry created from seed keywords + features)
 *   - ListingAuditReport (LLM-scored COSMO/Rufus rubric output per generated version)
 *
 * Depends on @Global() StructuredModule for schema-bound LLM calls and @Global() PrismaModule
 * for DB access, so no extra `imports:` are needed here.
 */
@Module({
  controllers: [ListingStudioController],
  providers: [ListingStudioService],
  exports: [ListingStudioService],
})
export class ListingStudioModule {}
