import { Global, Module } from '@nestjs/common';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';
import { WebhookCron } from './webhook.cron';
import { DeliveryController } from './delivery.controller';
import { DeliveryService } from './delivery.service';

@Global()
@Module({
  controllers: [WebhookController, DeliveryController],
  providers: [WebhookService, WebhookCron, DeliveryService],
  exports: [WebhookService, DeliveryService],
})
export class WebhookModule {}
