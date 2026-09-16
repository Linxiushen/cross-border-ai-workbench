import { Global, Module, OnModuleDestroy, OnModuleInit, Logger } from '@nestjs/common';
import { initTracer, shutdownTracer } from './tracer';

/**
 * TracingModule —— global OTel tracer bootstrap.
 *
 * Pattern: this lives next to the existing `common/tracing.init.ts` (which is
 * the NodeSDK auto-instrumentation entrypoint loaded before Nest bootstraps).
 * That file gives you automatic spans for HTTP, GraphQL, Prisma, etc.
 *
 * This module covers the *other* half — manual instrumentation. It exports a
 * tracer registered as 'neptune' and ensures the BasicTracerProvider that
 * backs it is started during Nest init (so even if `OTEL_ENABLED !== 'true'`
 * and the NodeSDK never started, manual `getTracer('neptune')` calls still
 * work and either ship to OTLP, log to console, or no-op silently).
 *
 * Important: keep this module's dependency surface tiny. It must not import
 * anything that triggers Prisma init at module-resolution time, or we get a
 * circular bootstrap.
 */
@Global()
@Module({})
export class TracingModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TracingModule.name);

  onModuleInit() {
    const mode = initTracer();
    this.logger.log(`tracing initialized: mode=${mode}`);
  }

  async onModuleDestroy() {
    await shutdownTracer();
  }
}
