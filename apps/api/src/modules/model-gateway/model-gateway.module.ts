import { Module } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma.module';
import { GatewayHttpService } from './gateway-http.service';
import { GatewaySecretsService } from './gateway-secrets.service';
import { ModelGatewayController } from './model-gateway.controller';
import { ModelGatewayService } from './model-gateway.service';
import { GatewayLlmTransport } from '../agent/runtime/gateway-llm.transport';

@Module({
  imports: [PrismaModule],
  controllers: [ModelGatewayController],
  providers: [ModelGatewayService, GatewayHttpService, GatewaySecretsService, GatewayLlmTransport],
  exports: [ModelGatewayService, GatewayHttpService, GatewayLlmTransport],
})
export class ModelGatewayModule {}
