import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { OpsDigestService } from './ops-digest.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';

@ApiTags('ops-digest-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/ops-digest')
export class OpsDigestController {
  constructor(private readonly digest: OpsDigestService) {}

  /** 预览：拉数据 + 渲染，但不发送。调试 / 验证邮件格式 */
  @Get('preview')
  async preview() {
    const data = await this.digest.composeWeekly();
    return { data, renderedBody: this.digest.renderBody(data) };
  }

  /**
   * 全局发送：发到 ALERT_EMAIL_TO（cron 行为）。
   * 不传 toEmail 时走默认；显式 broadcast=true 才会发全局，避免误点扰民。
   */
  @Post('send')
  send(@Body() body: { broadcast?: boolean } = {}) {
    if (!body.broadcast) {
      return { sent: false, reason: 'pass {broadcast: true} to confirm sending to all ops' };
    }
    return this.digest.sendWeekly();
  }

  /**
   * 自助：只发到当前 admin 自己的邮箱，不打扰其他 ops。
   * 用于"我想看看上周数据，但又懒得读 JSON 预览"。
   */
  @Post('send-me')
  sendToMe(@Req() req: Request) {
    const user: any = (req as any).user ?? {};
    const email: string | undefined = user.email;
    if (!email) return { sent: false, reason: 'no email on user record' };
    return this.digest.sendWeekly({ toEmail: email, dedupeSuffix: `self:${email}`, privateOnly: true });
  }
}
