import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { QuotaService } from './quota.service';
import { QuotaInterceptor } from './quota.interceptor';

/**
 * QuotaModule — global module so any controller can opt-in via `@Quota({target})`.
 *
 * Stream E (per-tenant per-tool quota) sibling to:
 *   - BillingModule.QuotaService  (credit-based daily/monthly caps)
 *   - IdempotencyModule           (replay safety)
 *
 * Distinct concerns:
 *   - BillingModule.QuotaService throttles *credit spend*. This module
 *     throttles *call frequency* per (tenantId, target). A request can pass
 *     billing's daily cap but still be denied here for hammering one tool.
 */
@Global()
@Module({
  providers: [
    QuotaService,
    { provide: APP_INTERCEPTOR, useClass: QuotaInterceptor },
  ],
  exports: [QuotaService],
})
export class QuotaModule {}
