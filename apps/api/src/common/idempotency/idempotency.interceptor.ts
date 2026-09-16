import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, from, of } from 'rxjs';
import { tap, switchMap, catchError } from 'rxjs/operators';
import {
  IDEMPOTENT_KEY,
  IDEMPOTENCY_HEADER,
  IdempotentOptions,
  parseTtlMs,
} from './idempotency.decorator';
import { IdempotencyService } from './idempotency.service';

/**
 * IdempotencyInterceptor — wires @Idempotent() handlers to the persistence
 * layer.
 *
 * Flow:
 *   1. If handler is not @Idempotent() → pass through.
 *   2. If no `Idempotency-Key` header → pass through (opt-in client).
 *   3. Otherwise, lookup → on HIT replay statusCode + body.
 *   4. On MISS, run the handler, capture result, persist, then return.
 *
 * In-flight de-dup: an in-memory map keeps two concurrent same-key requests
 * within one process from racing the handler. Cross-process races land on
 * the DB unique constraint — the second writer falls into `update` and
 * keeps the first body (see service.store()).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);
  private readonly inflight = new Map<string, Promise<any>>();

  constructor(
    private readonly reflector: Reflector,
    private readonly service: IdempotencyService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const opts = this.reflector.get<IdempotentOptions | undefined>(
      IDEMPOTENT_KEY,
      ctx.getHandler(),
    );
    if (!opts) return next.handle();

    const httpCtx = ctx.switchToHttp();
    const req = httpCtx.getRequest<any>();
    const res = httpCtx.getResponse<any>();
    if (!req || !res || typeof req.method !== 'string') return next.handle();

    // We only short-circuit body-bearing methods. GET / HEAD are always safe.
    const method = String(req.method).toUpperCase();
    if (method === 'GET' || method === 'HEAD') return next.handle();

    const rawKey =
      req.headers?.[IDEMPOTENCY_HEADER] ??
      req.headers?.[IDEMPOTENCY_HEADER.toUpperCase()] ??
      req.headers?.['Idempotency-Key'];
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!key || key.length > 200) return next.handle();

    const tenantId = req.user?.tenantId;
    if (!tenantId) return next.handle();

    const endpoint =
      opts.endpoint ??
      `${ctx.getClass().name}.${ctx.getHandler().name}`;
    const ttlMs = parseTtlMs(opts.ttl);
    const inflightKey = `${tenantId}::${endpoint}::${key}`;

    return from(
      this.service.lookup({ tenantId, endpoint, key }),
    ).pipe(
      switchMap((hit) => {
        if (hit) {
          res.setHeader?.('Idempotent-Replay', 'true');
          res.status?.(hit.statusCode);
          return of(hit.body);
        }
        // De-dupe in-process concurrent calls so the handler runs once.
        const pending = this.inflight.get(inflightKey);
        if (pending) {
          return from(pending);
        }
        const exec = new Promise<any>((resolve, reject) => {
          let captured: any = undefined;
          next
            .handle()
            .pipe(
              tap((v) => {
                captured = v;
              }),
            )
            .subscribe({
              next: () => undefined,
              error: (err) => {
                this.inflight.delete(inflightKey);
                reject(err);
              },
              complete: () => {
                const status =
                  typeof res.statusCode === 'number' ? res.statusCode : 200;
                this.service
                  .store({
                    tenantId,
                    endpoint,
                    key,
                    statusCode: status,
                    body: opts.storeBody !== false ? captured ?? null : null,
                    ttlMs,
                  })
                  .catch(() => undefined)
                  .finally(() => {
                    this.inflight.delete(inflightKey);
                    resolve(captured);
                  });
              },
            });
        });
        this.inflight.set(inflightKey, exec);
        return from(exec);
      }),
      catchError((err) => {
        // Bubble HttpException untouched; everything else as-is.
        if (err instanceof HttpException) throw err;
        throw err;
      }),
    );
  }
}
