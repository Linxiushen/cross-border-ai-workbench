import { Module } from '@nestjs/common';
import { ByokController } from './byok.controller';
import { ByokService } from './byok.service';
import { ByokResolverService } from './byok-resolver.service';

/**
 * ByokModule — Bring-Your-Own-Key for LLM providers.
 *
 * Background
 * ----------
 * Larger tenants don't want their LLM spend wrapped in our bill — they have
 * their own Anthropic / OpenAI / DeepSeek / Gemini contracts and want the
 * cost attributed directly to those accounts. They also occasionally want to
 * pin a custom base URL (Azure, self-hosted proxy, region failover) or pin
 * a model name. BYOK gives them both knobs.
 *
 * Storage strategy
 * ----------------
 * Keys are encrypted at rest with AES-256-GCM under a server-side master key
 * (`BYOK_MASTER_KEY`). The plaintext leaves the server only in two contexts:
 *   1. the test endpoint, which probes the provider then discards the value;
 *   2. internal `ByokResolverService.resolveKey()` calls from the agent
 *      runtime, which hand the plaintext to the SDK constructor and then
 *      drop the reference.
 * The API NEVER returns the plaintext key in list / detail / update responses;
 * the UI only sees a short masked prefix (`sk-ant-…abcd`).
 *
 * Resolver
 * --------
 * `ByokResolverService` is exported so the agent runtime — and anything else
 * that needs to talk to an LLM — can fetch the per-tenant key without
 * importing the encryption logic directly. If no tenant key is configured
 * for a provider, the resolver returns `undefined` and callers fall back to
 * the global `process.env.<PROVIDER>_API_KEY`.
 */
@Module({
  controllers: [ByokController],
  providers: [ByokService, ByokResolverService],
  exports: [ByokResolverService],
})
export class ByokModule {}
