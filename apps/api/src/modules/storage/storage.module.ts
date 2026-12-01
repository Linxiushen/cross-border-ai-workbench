import { Global, Module } from '@nestjs/common';
import { StorageService } from './storage.service';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

@Global()
@Module({
  imports: [ModelGatewayModule],
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
