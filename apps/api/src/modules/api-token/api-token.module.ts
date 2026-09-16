import { Module } from '@nestjs/common';
import { ApiTokenController } from './api-token.controller';
import { ApiTokenService } from './api-token.service';
import { ApiTokenGuard } from './api-token.guard';
import { AdminGuard } from '../admin/admin.guard';

/**
 * ApiTokenModule — Personal Access Tokens for SDK / CLI / programmatic clients.
 *
 * The web app uses JWT (short-lived access + refresh). Long-running clients —
 * the CLI, headless agents, build pipelines, the SDK — need a stable bearer
 * credential they can store and rotate. PATs fill that gap.
 *
 * Storage: only the sha256 hash of the random suffix is persisted. The plaintext
 * leaves the server exactly once in the POST /api-tokens response. Losing the
 * tail means the user must rotate.
 *
 * Guard wiring:
 *   - ApiTokenController itself is JWT-guarded (a user manages their own tokens
 *     from the web UI; admins can list across tenants).
 *   - ApiTokenGuard is exported so feature modules can accept
 *     "Authorization: Token <token>" on read-only / SDK-facing routes without
 *     dropping JWT support elsewhere.
 */
@Module({
  controllers: [ApiTokenController],
  providers: [ApiTokenService, ApiTokenGuard, AdminGuard],
  exports: [ApiTokenService, ApiTokenGuard],
})
export class ApiTokenModule {}
