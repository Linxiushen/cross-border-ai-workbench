import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { QuotaService } from './quota.service';
import { ReconciliationService } from './reconciliation.service';
import { BillingEventStore } from './event-store.service';
import { BillingEventController, BillingEventAdminController } from './event-store.controller';
import { SeedPricingRuntime } from './seed-pricing.runtime';
import { AdminGuard } from '../admin/admin.guard';

@Module({
  controllers: [BillingController, BillingEventController, BillingEventAdminController],
  providers: [
    BillingService,
    QuotaService,
    ReconciliationService,
    BillingEventStore,
    SeedPricingRuntime,
    AdminGuard,
  ],
  exports: [BillingService, QuotaService, ReconciliationService, BillingEventStore, SeedPricingRuntime],
})
export class BillingModule {}
