import { Module } from '@nestjs/common';
import { StripeClient } from './stripe-client.service';
import { StripeBillingService } from './stripe-billing.service';
import { StripeWebhookService } from './stripe-webhook.service';
import {
  StripeBillingController,
  StripeBillingAdminController,
  StripeWebhookController,
} from './stripe-billing.controller';
import { SelfServeBillingService } from './self-serve.service';
import { SelfServeBillingController } from './self-serve.controller';
import { AdminGuard } from '../admin/admin.guard';
import { BillingModule } from '../billing/billing.module';

@Module({
  imports: [BillingModule],
  controllers: [
    StripeBillingController,
    StripeBillingAdminController,
    StripeWebhookController,
    SelfServeBillingController,
  ],
  providers: [
    StripeClient,
    StripeBillingService,
    StripeWebhookService,
    SelfServeBillingService,
    AdminGuard,
  ],
  exports: [StripeBillingService, StripeClient, SelfServeBillingService],
})
export class StripeBillingModule {}
