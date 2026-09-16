import { CallHandler, ExecutionContext, Injectable, NestInterceptor, Optional } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { MetricsService } from './metrics.service';
import { SloService } from './slo.service';

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(
    private readonly metrics: MetricsService,
    @Optional() private readonly slo?: SloService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if ((ctx.getType() as any) === 'graphql') return next.handle();
    const req: any = ctx.switchToHttp().getRequest();
    if (!req) return next.handle();
    const route = req.route?.path ?? req.url;
    if (route === '/metrics' || route?.startsWith('/api/v1/health') || route?.startsWith('/admin/slo')) {
      return next.handle();
    }
    const start = Date.now();
    const labelsFor = (status: number) => ({ method: req.method, route, status: String(status) });

    return next.handle().pipe(
      tap({
        next: () => {
          const res = ctx.switchToHttp().getResponse();
          const status = res.statusCode ?? 200;
          const ms = Date.now() - start;
          const labels = labelsFor(status);
          this.metrics.httpRequests.inc(labels);
          this.metrics.httpDuration.observe(labels, ms);
          this.slo?.record(req.method, route, status, ms);
        },
        error: (err) => {
          const status = err?.status ?? 500;
          const ms = Date.now() - start;
          const labels = labelsFor(status);
          this.metrics.httpRequests.inc(labels);
          this.metrics.httpDuration.observe(labels, ms);
          this.slo?.record(req.method, route, status, ms);
        },
      }),
    );
  }
}
