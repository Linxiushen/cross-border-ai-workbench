import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, from } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { ApprovalService, CheckApprovalContext } from './approval.service';

export const APPROVAL_KEY = 'neptune:approval';

export interface RequiresApprovalOptions {
  /** publish_listing / send_email / spend_over_usd / delete_data / custom */
  target: string;
  /**
   * 选填：从 (req.body, req.params, req.query) 中抽取阈值上下文。
   * 比如 spend_over_usd 需要返回 { amountUsd: 1234 }。
   * 默认实现把 body 整体透传给阈值判断函数。
   */
  contextFrom?: (req: any) => CheckApprovalContext;
  /**
   * 选填：从请求里取出"原始 payload"作为 ApprovalRequest.payloadJson。
   * 默认取 req.body（已脱敏过的字段由调用方自己处理）。
   */
  payloadFrom?: (req: any) => Record<string, unknown>;
}

/**
 * @RequiresApproval({ target }) —— 在执行 controller 方法前检查租户审批策略。
 *
 * 命中策略时：
 *   1. 创建一条 pending ApprovalRequest
 *   2. 抛 ApprovalPending（HTTP 202 Accepted）阻断方法执行
 *   3. 调用端收到 { status: 'pending', approvalRequestId, ... }
 *
 * 未命中时（无策略 / requireApproval=false / 阈值不到）：直接放行。
 *
 * 该装饰器对方法签名零侵入；如果调用方需要"批准后真正执行"，应该在
 * approve 之后由调用方/agent 重放一次同样的请求（typical HITL flow）。
 */
export const RequiresApproval = (options: RequiresApprovalOptions) =>
  SetMetadata(APPROVAL_KEY, options);

/**
 * HTTP 202 异常体——前端识别这个 title 后展示"已提交审批"提示。
 */
export class ApprovalPendingException extends HttpException {
  constructor(payload: {
    target: string;
    approvalRequestId: string;
    expiresAt: Date;
  }) {
    super(
      {
        statusCode: HttpStatus.ACCEPTED,
        title: 'approval_pending',
        detail:
          `Action "${payload.target}" requires human approval. ` +
          `Request ${payload.approvalRequestId} is pending review.`,
        approvalRequestId: payload.approvalRequestId,
        target: payload.target,
        expiresAt: payload.expiresAt.toISOString(),
      },
      HttpStatus.ACCEPTED,
    );
  }
}

/**
 * ApprovalInterceptor —— 把 @RequiresApproval 元数据转成实际的策略检查。
 *
 * 注册方式（任选其一）：
 *   - 在需要的 controller 上 @UseInterceptors(ApprovalInterceptor)
 *   - 在 module 里 { provide: APP_INTERCEPTOR, useClass: ApprovalInterceptor }
 *     做全局拦截器
 *
 * 因为 ApprovalModule 是 @Global，且 ApprovalInterceptor 在 providers 中，
 * 任意 controller 都可以直接通过 DI 拿到它。
 */
@Injectable()
export class ApprovalInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ApprovalInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly svc: ApprovalService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const opts = this.reflector.get<RequiresApprovalOptions | undefined>(
      APPROVAL_KEY,
      ctx.getHandler(),
    );
    if (!opts?.target) return next.handle();

    const httpCtx = ctx.switchToHttp();
    const req = httpCtx.getRequest<any>();
    const tenantId = req?.user?.tenantId;
    const userId = req?.user?.userId;
    if (!tenantId || !userId) return next.handle();

    const context: CheckApprovalContext = opts.contextFrom
      ? (opts.contextFrom(req) ?? {})
      : (req.body ?? {});

    return from(this.svc.checkRequiresApproval(tenantId, opts.target, context)).pipe(
      switchMap(async (needs) => {
        if (!needs) return next.handle();

        const payload = opts.payloadFrom ? opts.payloadFrom(req) : (req.body ?? {});
        const request = await this.svc.create({
          tenantId,
          target: opts.target,
          payload: payload ?? {},
          requestedById: userId,
        });
        this.logger.log(
          `approval gate triggered tenant=${tenantId} target=${opts.target} req=${request.id}`,
        );
        throw new ApprovalPendingException({
          target: opts.target,
          approvalRequestId: request.id,
          expiresAt: request.expiresAt,
        });
      }),
      switchMap((stream) => stream as Observable<any>),
    );
  }
}
