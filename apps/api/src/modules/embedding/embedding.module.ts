import { Global, Module } from '@nestjs/common';
import { EmbeddingService, MockEmbeddingProvider } from './embedding.service';

@Global()
@Module({
  providers: [MockEmbeddingProvider, EmbeddingService],
  exports: [EmbeddingService],
})
export class EmbeddingModule {}
