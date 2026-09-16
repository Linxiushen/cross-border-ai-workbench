import { Global, Module } from '@nestjs/common';
import { TemplateEngineService } from './template-engine.service';
import { PromptComposerService } from './prompt-composer.service';
import { FewShotSelectorService } from './few-shot-selector.service';
import { PromptOptimizerService } from './prompt-optimizer.service';
import { PromptLabService } from './prompt-lab.service';
import { PromptLabController } from './prompt-lab.controller';
import { PromptLibraryController } from './library.controller';
import { PromptLibraryService } from './library.service';
import { StructuredModule } from '../structured/structured.module';

/**
 * PromptLabModule —— Prompt 工程工作台
 *
 * @Global 因为 TemplateEngine / Composer 是基础设施，别的模块（agent/rag/listing）
 * 会想直接复用来组装自己的 system prompt。
 *
 * 依赖：EmbeddingModule（@Global，提供 EmbeddingService）+ StructuredModule（LLM 强约束输出）。
 */
@Global()
@Module({
  imports: [StructuredModule],
  controllers: [PromptLabController, PromptLibraryController],
  providers: [
    TemplateEngineService,
    PromptComposerService,
    FewShotSelectorService,
    PromptOptimizerService,
    PromptLabService,
    PromptLibraryService,
  ],
  exports: [
    TemplateEngineService,
    PromptComposerService,
    FewShotSelectorService,
    PromptOptimizerService,
    PromptLabService,
    PromptLibraryService,
  ],
})
export class PromptLabModule {}
