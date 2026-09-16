import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * Global exception filter — emits RFC 7807 Problem Details responses.
 * https://www.rfc-editor.org/rfc/rfc7807
 *
 * - 隐藏 stack trace（生产）
 * - 加 traceId 关联日志
 * - 4xx 用 INFO，5xx 用 ERROR
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    // GraphQL 走自己的错误格式，不走这个 filter
    if ((host.getType() as any) === 'graphql') throw exception;

    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();
    if (!req || !res) throw exception;

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let title = 'Internal Server Error';
    let detail: string | undefined;
    let extra: Record<string, unknown> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        detail = body;
      } else if (typeof body === 'object' && body !== null) {
        const b = body as Record<string, unknown>;
        title = (b.error as string) ?? exception.name;
        if (Array.isArray(b.message)) {
          detail = (b.message as string[]).join('; ');
          extra.errors = b.message;
        } else if (typeof b.message === 'string') {
          detail = b.message;
        }
      } else {
        title = exception.name;
      }
    } else if (exception instanceof Error) {
      detail = process.env.NODE_ENV === 'production' ? 'Internal server error' : exception.message;
    }

    const problem = {
      type: `https://neptune.ai/errors/${status}`,
      title,
      status,
      detail,
      instance: req.url,
      traceId: req.id,
      ...extra,
    };

    if (status >= 500) {
      this.logger.error(`${req.method} ${req.url} → ${status}  ${detail ?? title}`, exception instanceof Error ? exception.stack : undefined);
    } else if (status >= 400) {
      this.logger.warn(`${req.method} ${req.url} → ${status}  ${detail ?? title}`);
    }

    res.status(status).type('application/problem+json').json(problem);
  }
}
