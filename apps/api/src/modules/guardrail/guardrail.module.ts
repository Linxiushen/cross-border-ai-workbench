import { Global, Module } from '@nestjs/common';
import { GuardrailPipelineService } from './guardrail-pipeline.service';
import { GuardrailService } from './guardrail.service';
import { GuardrailController } from './guardrail.controller';

/**
 * GuardrailModule —— LLM 输出护栏
 *
 * @Global 因为 listing / email / chat 等多个生成链路都要在返回前过护栏，
 * 直接注入 GuardrailService.evaluate 即可。
 */
@Global()
@Module({
  controllers: [GuardrailController],
  providers: [GuardrailPipelineService, GuardrailService],
  exports: [GuardrailPipelineService, GuardrailService],
})
export class GuardrailModule {}
