import { CallHandler, ExecutionContext, Injectable, NestInterceptor, Logger } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { AuditService } from './audit.service';

const SKIP_ACTIONS = new Set(['GET /api/v1/health', 'GET /api/v1/health/live', 'GET /api/v1/health/ready', 'GET /api/v1/metrics']);
const AUDITED_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditInterceptor.name);

  constructor(private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if ((ctx.getType() as any) === 'graphql') return next.handle();
    const req: any = ctx.switchToHttp().getRequest();
    if (!req) return next.handle();
    const action = `${req.method} ${req.route?.path ?? req.url}`;
    if (SKIP_ACTIONS.has(action) || !AUDITED_METHODS.has(req.method)) return next.handle();

    const start = Date.now();
    return next.handle().pipe(
      tap({
        next: () => this.persist(req, ctx, action, 'ok', start),
        error: (err) => this.persist(req, ctx, action, 'error', start, err),
      }),
    );
  }

  private persist(req: any, ctx: ExecutionContext, action: string, status: 'ok' | 'error', start: number, err?: any) {
    const res = ctx.switchToHttp().getResponse();
    this.audit.log({
      tenantId: req.user?.tenantId,
      userId: req.user?.userId,
      action,
      resource: req.route?.path,
      resourceId: req.params?.id,
      status: status === 'ok' ? (res.statusCode ?? 200) : (err?.status ?? 500),
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
      traceId: req.id,
      metadata: {
        duration_ms: Date.now() - start,
        ...(status === 'error' ? { error: err?.message } : {}),
      },
    }).catch(() => {});
  }
}
