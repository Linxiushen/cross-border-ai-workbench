import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { IdempotencyService } from './idempotency.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';

/**
 * IdempotencyModule — register globally so any controller can opt-in via
 * `@Idempotent()` without further wiring.
 *
 * PrismaModule is already `@Global()` so we don't import it explicitly;
 * IdempotencyService injects PrismaService directly.
 */
@Global()
@Module({
  providers: [
    IdempotencyService,
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
  exports: [IdempotencyService],
})
export class IdempotencyModule {}
