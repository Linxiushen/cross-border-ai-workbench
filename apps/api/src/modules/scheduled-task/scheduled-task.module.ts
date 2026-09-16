import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module';
import { NotificationModule } from '../notification/notification.module';
import { ScheduledTaskRunner } from './scheduled-task.runner';

/**
 * ScheduledTaskModule —— 跑用户在对话里设定的周期任务(ScheduledJob)。
 * 仅装 runner；创建/列出/取消的工具在 MCP 工具层(scheduled-task.tool.ts)。
 */
@Module({
  imports: [AgentModule, NotificationModule],
  providers: [ScheduledTaskRunner],
})
export class ScheduledTaskModule {}
