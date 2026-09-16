import { Injectable, Optional } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { AlertService } from '../../alert/alert.service';
import { WebhookService } from '../../webhook/webhook.service';

@Injectable()
export class EmailSendAction implements WorkflowAction {
  type = 'email_send' as const;
  description = '通过 AlertService 渠道发送邮件（仅给 admin 配置过的 email sink）';
  avgDurationSec = 3;
  paramsSchema = {
    subject: { type: 'string', required: true },
    body: { type: 'string', required: true },
    to_email: { type: 'string', description: '不传则发到全局 ALERT_EMAIL_TO' },
    severity: { type: 'string', description: 'info / warning / critical' },
  };

  constructor(@Optional() private readonly alerts?: AlertService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    if (!this.alerts) throw new Error('AlertService unavailable');
    const r = await this.alerts.send({
      dedupeKey: `workflow:${ctx.runId}:${ctx.nodeId}:${Date.now()}`,
      severity: (params.severity as any) || 'info',
      title: String(params.subject),
      body: String(params.body),
      force: true,
      toEmail: params.to_email,
      privateOnly: !!params.to_email,
    });
    return { outputs: { sent: r.sent, reason: r.reason }, summary: `email ${r.sent ? 'sent' : 'skipped: ' + r.reason}` };
  }
}

@Injectable()
export class WebhookEmitAction implements WorkflowAction {
  type = 'webhook_emit' as const;
  description = 'Emit 内部 webhook event 给所有订阅了该 event 的 webhook subscriptions';
  paramsSchema = {
    event_type: { type: 'string', required: true, description: '例 "workflow.completed" / "custom.x"' },
    data: { type: 'object', required: true, description: 'payload 数据' },
  };

  constructor(@Optional() private readonly webhooks?: WebhookService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    if (!this.webhooks) throw new Error('WebhookService unavailable');
    const r = await this.webhooks.emit(ctx.tenantId, String(params.event_type), params.data ?? {});
    return { outputs: r, summary: `dispatched ${r.dispatched} subs` };
  }
}
