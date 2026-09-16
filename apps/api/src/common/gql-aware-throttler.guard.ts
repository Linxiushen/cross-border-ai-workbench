import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * ThrottlerGuard 默认从 HTTP request 取 IP/header。
 * GraphQL 走 RPC context, 没有标准 HTTP res，会炸。
 * 简单方案：GraphQL 流量在外层（API gateway / nginx）做限流，本 guard 直接 skip。
 */
@Injectable()
export class GqlAwareThrottlerGuard extends ThrottlerGuard {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if ((context.getType() as any) === 'graphql') return true;
    return super.canActivate(context);
  }
}
