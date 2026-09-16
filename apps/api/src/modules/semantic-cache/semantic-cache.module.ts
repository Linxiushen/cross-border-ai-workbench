import { Global, Module } from '@nestjs/common';
import { SemanticCacheService } from './semantic-cache.service';
import { SemanticCacheController } from './semantic-cache.controller';

/**
 * SemanticCacheModule —— 语义级 LLM 响应缓存
 *
 * @Global：listing/email/chat/RAG 任何 LLM 调用前都可 cache.cached(query, opts, producer)。
 * 依赖 EmbeddingModule（@Global）+ RouterModule（@Global，省下成本估算）+ PrismaService。
 */
@Global()
@Module({
  controllers: [SemanticCacheController],
  providers: [SemanticCacheService],
  exports: [SemanticCacheService],
})
export class SemanticCacheModule {}
