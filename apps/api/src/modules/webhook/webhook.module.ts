import { Global, Module } from '@nestjs/common';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';
import { WebhookCron } from './webhook.cron';
import { DeliveryController } from './delivery.controller';
import { DeliveryService } from './delivery.service';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';
import { WebhookHttpService } from './webhook-http.service';

@Global()
@Module({
  imports: [ModelGatewayModule],
  controllers: [WebhookController, DeliveryController],
  providers: [WebhookService, WebhookCron, DeliveryService, WebhookHttpService],
  exports: [WebhookService, DeliveryService],
})
export class WebhookModule {}
