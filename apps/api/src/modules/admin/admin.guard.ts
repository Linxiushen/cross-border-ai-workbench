import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { isAdminEmail } from '../../common/admin-emails';

/**
 * AdminGuard — 极简的"运营管理员"鉴权
 *
 * 第一阶段：从 env ADMIN_EMAILS 白名单判定（共享 isAdminEmail，与 /auth/me 同源）。
 * 后续：在 user 表加 isAdmin / role[] 字段，做 fine-grained RBAC。
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    if (!isAdminEmail(req.user?.email)) {
      throw new ForbiddenException('admin only');
    }
    return true;
  }
}
