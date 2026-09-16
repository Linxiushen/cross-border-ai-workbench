import { Module } from '@nestjs/common';
import { ChatReceiverService } from './chat-receiver.service';
import { SlackController } from './slack.controller';
import { DiscordController } from './discord.controller';
import { LarkController } from './lark.controller';
import { ChatAdminConfigController } from './admin-config.controller';
import { AgentModule } from '../agent/agent.module';

/**
 * Chat-receiver module
 *
 * Public webhook endpoints that turn inbound Slack / Discord / Lark messages
 * into Agent runtime invocations and reply back through the platform's API.
 *
 * Three receiver controllers (one per platform) all share a single
 * ChatReceiverService that does the actual:
 *   1. integration lookup by tenant + platform + workspace
 *   2. agent.converse() invocation (programmatic, not via HTTP)
 *   3. reply truncation / chunking
 *   4. event row persistence (latency, status, errors)
 *
 * The admin controller is JWT-guarded; the three receivers are PUBLIC but
 * each verifies the platform-native signature header before doing any work.
 */
@Module({
  imports: [AgentModule],
  controllers: [
    SlackController,
    DiscordController,
    LarkController,
    ChatAdminConfigController,
  ],
  providers: [ChatReceiverService],
  exports: [ChatReceiverService],
})
export class ChatReceiverModule {}
