import { Module } from '@nestjs/common';
import { A2aService } from './a2a.service';
import { A2aDiscoveryController } from './a2a-discovery.controller';
import { A2aMessageController } from './a2a-message.controller';
import { AgentModule } from '../agent/agent.module';
import { ApiTokenModule } from '../api-token/api-token.module';

/**
 * A2A Module — exposes Neptune's agent over Google's Agent-to-Agent protocol.
 *
 * Mounted independently from AgentModule so the protocol surface can be
 * versioned / feature-flagged separately. The actual conversation engine lives
 * in AgentModule (we import to reuse AgentService.converse), and PAT auth
 * lives in ApiTokenModule (imported for ApiTokenGuard).
 *
 * Controller split rationale:
 *   - A2aDiscoveryController serves the public .well-known card. No guard.
 *   - A2aMessageController handles message ingest, session inspection, cancel
 *     and SSE streaming — all PAT-guarded with `agent:converse` scope.
 *
 * Keeping them separate makes the public/private split obvious at the file
 * level and prevents an accidental guard-on-everything refactor from leaking
 * tenant data via the agent card.
 */
@Module({
  imports: [AgentModule, ApiTokenModule],
  controllers: [A2aDiscoveryController, A2aMessageController],
  providers: [A2aService],
  exports: [A2aService],
})
export class A2aModule {}
