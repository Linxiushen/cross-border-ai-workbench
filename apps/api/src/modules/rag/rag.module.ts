import { Global, Module } from '@nestjs/common';
import { RagService } from './rag.service';
import { RagController } from './rag.controller';
import { HydeRerankService } from './hyde-rerank.service';
import { CragService } from './crag.service';
import { RetrievalRouterService } from './retrieval-router.service';
import { MultiQueryService } from './multi-query.service';

@Global()
@Module({
  controllers: [RagController],
  providers: [RagService, HydeRerankService, CragService, RetrievalRouterService, MultiQueryService],
  exports: [RagService, HydeRerankService, CragService, RetrievalRouterService, MultiQueryService],
})
export class RagModule {}
