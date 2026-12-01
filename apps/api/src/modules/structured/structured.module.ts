import { Global, Module } from '@nestjs/common';
import { StructuredOutputService } from './structured-output.service';
import { SelfConsistencyService } from './self-consistency.service';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

@Global()
@Module({
  imports: [ModelGatewayModule],
  providers: [StructuredOutputService, SelfConsistencyService],
  exports: [StructuredOutputService, SelfConsistencyService],
})
export class StructuredModule {}
