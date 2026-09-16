import { Global, Module } from '@nestjs/common';
import { StructuredOutputService } from './structured-output.service';
import { SelfConsistencyService } from './self-consistency.service';

@Global()
@Module({
  providers: [StructuredOutputService, SelfConsistencyService],
  exports: [StructuredOutputService, SelfConsistencyService],
})
export class StructuredModule {}
