import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, from } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { QUOTA_KEY, QuotaOptions } from './quota.decorator';
import { QuotaService } from './quota.service';

/**
 * QuotaInterceptor — enforces ToolQuotaPolicy on @Quota({target}) handlers.
 *
 * Flow:
 *   1. No @Quota metadata → pass-through (free path).
 *   2. No tenantId on request (unauthenticated route) → pass-through; the
 *      JwtAuthGuard is the source of truth for who-you-are.
 *   3. QuotaService.tryConsume → null = no policy = allowed (open default).
 *   4. allowed=true → set X-RateLimit-* headers and forward.
 *   5. allowed=false → HTTP 429 with `retryAfterSeconds` body and Retry-After.
 */
@Injectable()
export class QuotaInterceptor implements NestInterceptor {
  private readonly logger = new Logger(QuotaInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly quota: QuotaService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const opts = this.reflector.get<QuotaOptions | undefined>(
      QUOTA_KEY,
      ctx.getHandler(),
    );
    if (!opts?.target) return next.handle();

    const httpCtx = ctx.switchToHttp();
    const req = httpCtx.getRequest<any>();
    const res = httpCtx.getResponse<any>();
    const tenantId = req?.user?.tenantId;
    if (!tenantId) return next.handle();

    return from(this.quota.tryConsume(tenantId, opts.target)).pipe(
      switchMap((result) => {
        if (!result) {
          // no policy → open by default
          return next.handle();
        }
        // Inform clients of their budget; same headers across allow & deny.
        try {
          res.setHeader?.('X-RateLimit-Limit', String(result.maxCalls));
          res.setHeader?.('X-RateLimit-Remaining', String(result.remaining));
          res.setHeader?.('X-RateLimit-Reset', String(
            Math.ceil(result.resetAt.getTime() / 1000),
          ));
        } catch {
          /* header write best-effort */
        }
        if (result.allowed) return next.handle();

        const retryAfter = Math.max(
          1,
          Math.ceil((result.resetAt.getTime() - Date.now()) / 1000),
        );
        try {
          res.setHeader?.('Retry-After', String(retryAfter));
        } catch {}
        this.logger.warn(
          `quota denied tenant=${tenantId} target=${opts.target} ` +
            `cap=${result.maxCalls}/${result.windowSeconds}s`,
        );
        throw new HttpException(
          {
            statusCode: 429,
            title: 'quota_exceeded',
            detail:
              `Per-tenant quota exceeded for "${opts.target}". ` +
              `Limit ${result.maxCalls} per ${result.windowSeconds}s.`,
            retryAfterSeconds: retryAfter,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }),
    );
  }
}
