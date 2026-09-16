import { trace, context, Span, SpanStatusCode, Tracer } from '@opentelemetry/api';

/**
 * Tracer wrapper —— manual OTel instrumentation for Neptune.
 *
 * Why a separate module from `common/tracing.init.ts`?
 *   - `tracing.init.ts` boots the NodeSDK *before* Nest, with auto-
 *     instrumentation (HTTP, GraphQL, Prisma, fs/dns, etc). It only runs
 *     when `OTEL_ENABLED=true` — otherwise none of OTel is wired up.
 *   - This file is what application code calls: `getTracer('neptune')`. It
 *     must work even when the NodeSDK never started, so that adding spans
 *     to `agent.service.converse()` or the tool dispatcher doesn't crash
 *     dev or self-hosted deployments that don't have a collector.
 *
 * Lifecycle:
 *   - On first call to `initTracer()` (from TracingModule onModuleInit):
 *       * if NodeSDK already registered a global TracerProvider (env-driven
 *         `OTEL_ENABLED=true`), we just return 'auto' and trust that.
 *       * else if `OTEL_EXPORTER_OTLP_ENDPOINT` is set, we lazily build a
 *         NodeTracerProvider + OTLP HTTP exporter and register globally.
 *       * else if `OTEL_FALLBACK_CONSOLE=true`, we register a console
 *         exporter so dev can eyeball spans in stdout.
 *       * else we leave the @opentelemetry/api no-op tracer in place —
 *         `tracer.startSpan(...)` becomes a cheap no-op.
 *
 * Helpers:
 *   - `withSpan(name, fn, attrs?)` —— async wrapper that ends the span on
 *     both success and rejection, recording the exception in the latter.
 *     Use this for agent.service.converse() and tool dispatch:
 *
 *       return withSpan('agent.converse', () => doStuff(), { tenantId });
 */

/** Initialization modes — surfaced for debugging. */
export type TracerMode = 'auto' | 'otlp' | 'console' | 'noop';

let currentMode: TracerMode = 'noop';
let providerShutdown: (() => Promise<void>) | null = null;
let initOnce = false;

/**
 * Idempotent tracer initialization. Returns the chosen mode so callers can
 * log it. Subsequent calls return the cached mode without re-registering.
 */
export function initTracer(): TracerMode {
  if (initOnce) return currentMode;
  initOnce = true;

  // If NodeSDK started (OTEL_ENABLED=true), it has already called
  // `trace.setGlobalTracerProvider(...)` and registered auto-instrumentation.
  // Detect by checking whether the global provider's getTracer returns a
  // non-no-op tracer — easiest probe is to look for the env flag itself, since
  // the API doesn't expose "is this a no-op?" directly.
  if (process.env.OTEL_ENABLED === 'true') {
    currentMode = 'auto';
    return currentMode;
  }

  // OTLP HTTP path — only build the heavy SDK pieces if explicitly configured,
  // and only require() them lazily so they don't get pulled into bundles that
  // never opt in.
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (otlpEndpoint) {
    try {
      currentMode = bootOtlp(otlpEndpoint);
      return currentMode;
    } catch (e) {
      // Don't crash the app over a tracing init error — fall back.
      // eslint-disable-next-line no-console
      console.warn('[neptune-tracer] OTLP init failed, falling back:', String(e));
    }
  }

  if (process.env.OTEL_FALLBACK_CONSOLE === 'true') {
    try {
      currentMode = bootConsole();
      return currentMode;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[neptune-tracer] console init failed, falling back to noop:', String(e));
    }
  }

  currentMode = 'noop';
  return currentMode;
}

/**
 * Get the named tracer. Always returns a tracer instance — when no provider
 * is registered, this is the @opentelemetry/api global no-op tracer, which is
 * a cheap stub and totally safe to call.
 */
export function getTracer(name = 'neptune', version?: string): Tracer {
  return trace.getTracer(name, version);
}

/**
 * Async wrapper around a span — most callers should reach for this instead of
 * managing `startSpan` / `end` manually. The span is automatically closed,
 * exceptions are recorded, and the span status is set to ERROR on rejection.
 */
export async function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T> | T,
  attrs?: Record<string, string | number | boolean>,
): Promise<T> {
  const tracer = getTracer('neptune');
  const span = tracer.startSpan(name, { attributes: attrs });
  try {
    return await context.with(trace.setSpan(context.active(), span), () => fn(span));
  } catch (err: any) {
    span.recordException(err);
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: err?.message ?? String(err),
    });
    throw err;
  } finally {
    span.end();
  }
}

/** Best-effort flush + shutdown — called from TracingModule.onModuleDestroy. */
export async function shutdownTracer(): Promise<void> {
  if (providerShutdown) {
    try {
      await providerShutdown();
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[neptune-tracer] shutdown error:', String(e));
    }
    providerShutdown = null;
  }
}

/* ─────────────────── Lazy SDK boot helpers ─────────────────── */

function bootOtlp(endpoint: string): TracerMode {
  // require() is intentional — keeps these out of the cold path when OTEL is
  // disabled. The packages are declared in apps/api/package.json so this
  // resolves at runtime in production builds.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { NodeTracerProvider } = require('@opentelemetry/sdk-trace-node');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { BatchSpanProcessor, SimpleSpanProcessor } = require('@opentelemetry/sdk-trace-base');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { resourceFromAttributes } = require('@opentelemetry/resources');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sem = require('@opentelemetry/semantic-conventions');

  const exporter = new OTLPTraceExporter({ url: endpoint });
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [sem.ATTR_SERVICE_NAME]: 'neptune-api',
      [sem.ATTR_SERVICE_VERSION]: process.env.npm_package_version ?? '0.1.0',
    }),
  });
  const processor =
    process.env.OTEL_BATCH === 'false'
      ? new SimpleSpanProcessor(exporter)
      : new BatchSpanProcessor(exporter);
  provider.addSpanProcessor(processor);
  provider.register();
  providerShutdown = async () => {
    await provider.shutdown();
  };
  return 'otlp';
}

function bootConsole(): TracerMode {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { NodeTracerProvider } = require('@opentelemetry/sdk-trace-node');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ConsoleSpanExporter, SimpleSpanProcessor } = require('@opentelemetry/sdk-trace-base');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { resourceFromAttributes } = require('@opentelemetry/resources');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sem = require('@opentelemetry/semantic-conventions');

  const exporter = new ConsoleSpanExporter();
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [sem.ATTR_SERVICE_NAME]: 'neptune-api',
    }),
  });
  provider.addSpanProcessor(new SimpleSpanProcessor(exporter));
  provider.register();
  providerShutdown = async () => {
    await provider.shutdown();
  };
  return 'console';
}
