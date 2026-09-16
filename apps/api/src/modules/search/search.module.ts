import { Module } from '@nestjs/common';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

/**
 * SearchModule —— Universal search across tenant-scoped Prisma tables.
 *
 * Surfaces a single endpoint `GET /v1/search?q=` that fans out into parallel
 * `contains` queries on ListingDraft / OpportunityScan / Conversation /
 * KeywordTerm / AsinSnapshot. No new Prisma models — pure query composition.
 *
 * Wired into AppModule so the command palette can route "Search everything"
 * to a real backend instead of just client-side filtering of nav links.
 */
@Module({
  controllers: [SearchController],
  providers: [SearchService],
  exports: [SearchService],
})
export class SearchModule {}
