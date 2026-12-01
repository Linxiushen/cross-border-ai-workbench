import { Global, Module } from '@nestjs/common';
import { WebSearchService } from './web-search.service';
import { WebSearchController } from './web-search.controller';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

/**
 * WebSearchModule — gives the LLM real internet data so the pipelines stop
 * fabricating. @Global so any module (keyword-intel / opportunity-finder /
 * review-mining / MCP tools) can inject WebSearchService without re-importing.
 */
@Global()
@Module({
  imports: [ModelGatewayModule],
  controllers: [WebSearchController],
  providers: [WebSearchService],
  exports: [WebSearchService],
})
export class WebSearchModule {}
