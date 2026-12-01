import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { abortableDelay } from '../../../common/abortable';

/**
 * sleep action —— 单纯等待 N 秒。
 * 用于: 跨 API rate limit 等待 / 给上游异步任务时间收尾 / 节流多个 webhook 之间的间隔。
 *
 * 上限 5 分钟，超过应该拆成多步或用 cron 调度而不是阻塞 worker。
 */
@Injectable()
export class SleepAction implements WorkflowAction {
  type = 'sleep' as const;
  description = '等待 N 秒；上限 300 秒';
  paramsSchema = {
    seconds: { type: 'integer', required: true, description: '等待秒数 (1..300)' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const sec = Math.min(Math.max(Number(params.seconds) || 1, 1), 300);
    await abortableDelay(sec * 1000, ctx.signal);
    return { outputs: { slept_sec: sec }, summary: `slept ${sec}s` };
  }
}
