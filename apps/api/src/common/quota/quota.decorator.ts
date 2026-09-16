import { SetMetadata } from '@nestjs/common';

/**
 * @Quota({ target }) — opt-in per-tenant per-target rate limiting.
 *
 * `target` is a logical label (typically an MCP tool name or agent endpoint
 * identifier) used as the policy key alongside tenantId. Examples:
 *   • agent.converse
 *   • image.create
 *   • opportunity.createScan
 *
 * The QuotaInterceptor enforces a rolling-window cap, reading the policy from
 * ToolQuotaPolicy (`{ windowSeconds, maxCalls }`) and recording violations in
 * QuotaViolation. When no policy is configured for the tenant/target the
 * interceptor silently passes (open-by-default — admins explicitly tighten).
 */
export const QUOTA_KEY = 'neptune:quota';

export interface QuotaOptions {
  /** Logical quota bucket — MCP tool name or agent endpoint label. */
  target: string;
}

export const Quota = (options: QuotaOptions) => SetMetadata(QUOTA_KEY, options);
