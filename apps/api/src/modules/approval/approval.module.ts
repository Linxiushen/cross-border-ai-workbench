import { Global, Module } from '@nestjs/common';
import { ApprovalService } from './approval.service';
import { ApprovalController } from './approval.controller';
import { ApprovalInterceptor } from './approval.decorator';
import { ApprovalExpiryCron } from './approval.cron';
import { AdminGuard } from '../admin/admin.guard';

/**
 * ApprovalModule —— Human-in-the-Loop (HITL) approval gates.
 *
 * 标记 @Global 因为 listing-studio / email-campaign / publish / dsar 等多个
 * 模块都需要在动作执行前调用 ApprovalService.checkRequiresApproval 或挂
 * @RequiresApproval 装饰器。把它放到全局后，下游模块直接注入 ApprovalService
 * 即可，无需在各自 module 里 import。
 *
 * Architecture:
 *   - ApprovalService   主业务：policy 查询、request 创建、approve/deny
 *   - ApprovalController REST API：管理员审批 + 普通用户列出自己的待审
 *   - @RequiresApproval / ApprovalInterceptor  装饰任意 controller 方法，
 *     命中策略时抛 ApprovalPending（HTTP 202）而不是真正执行
 *   - ApprovalExpiryCron  每小时把超时 pending 标记为 expired
 */
@Global()
@Module({
  controllers: [ApprovalController],
  providers: [ApprovalService, ApprovalInterceptor, ApprovalExpiryCron, AdminGuard],
  exports: [ApprovalService, ApprovalInterceptor],
})
export class ApprovalModule {}
