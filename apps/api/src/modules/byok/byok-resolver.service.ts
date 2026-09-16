import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { ByokService, ByokProvider, defaultBaseUrl } from './byok.service';

/**
 * Result handed back to the agent runtime / any other LLM caller.
 *
 * `apiKey` is plaintext — it has to be, the SDK constructor takes a string.
 * `baseUrl` is whatever the tenant configured (or the provider default if
 * they left it blank).  `modelOverride` lets the tenant pin a specific
 * upstream model name (useful for Azure deployments, custom routes, etc.).
 */
export interface ResolvedByokKey {
  apiKey: string;
  baseUrl: string;
  modelOverride: string | null;
  rowId: string;
}

/**
 * In-memory cache: tenants don't change BYOK keys per request, and we don't
 * want to round-trip Postgres + decrypt every single agent turn. 60 seconds
 * is short enough that a rotation is reflected before the user notices, and
 * long enough that a busy tenant's burst of conversations all share one read.
 *
 * NOTE: we cache the resolved plaintext key in process memory deliberately —
 * forcing a re-decrypt every turn would mean keeping the master key warm and
 * burning cycles in the hot path. The trade-off is that an attacker with RCE
 * already wins everything, so we don't gain anything by encrypting twice.
 */
const CACHE_TTL_MS = 60 * 1000;

interface CacheEntry {
  expiresAt: number;
  value: ResolvedByokKey | null;
}

@Injectable()
export class ByokResolverService {
  private readonly logger = new Logger(ByokResolverService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly byok: ByokService,
  ) {}

  /**
   * Cache key shape — keep providers in separate buckets so flipping one
   * provider's `enabled` flag doesn't poison the cache for the others.
   */
  private cacheKey(tenantId: string, provider: ByokProvider): string {
    return `${tenantId}::${provider}`;
  }

  /**
   * Resolve a tenant's BYOK entry for a given provider. Returns `undefined`
   * when:
   *   - no row exists for that tenant + provider, or
   *   - the row exists but is `enabled: false`, or
   *   - the stored ciphertext can't be decrypted (master key rotated?).
   *
   * Callers are expected to fall back to `process.env.<PROVIDER>_API_KEY` in
   * those cases — see `anthropic-agent.runtime.ts` for the exemplar.
   *
   * Side effects:
   *   - bumps `lastUsedAt` (fire-and-forget) so the UI can show "last used 4
   *     hours ago" without a separate analytics pipeline.
   *   - caches the resolved value for `CACHE_TTL_MS`.
   */
  async resolveKey(
    tenantId: string,
    provider: ByokProvider,
  ): Promise<ResolvedByokKey | undefined> {
    const ck = this.cacheKey(tenantId, provider);
    const cached = this.cache.get(ck);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value ?? undefined;
    }

    const row = await this.prisma.tenantLlmKey
      .findFirst({ where: { tenantId, provider, enabled: true } })
      .catch((err) => {
        // If the table doesn't exist yet (fresh migration not applied) the
        // resolver must NOT crash — every LLM call would explode. Log once
        // and fall through to "no BYOK", which means "use env vars".
        this.logger.debug(`BYOK lookup failed: ${err?.message ?? err}`);
        return null;
      });

    if (!row) {
      this.cache.set(ck, { expiresAt: Date.now() + CACHE_TTL_MS, value: null });
      return undefined;
    }

    let plaintext: string;
    try {
      plaintext = this.byok.decryptApiKey(row.apiKey);
    } catch (e: any) {
      this.logger.warn(
        `BYOK ${row.id} could not be decrypted, falling back to env: ${e?.message ?? e}`,
      );
      this.cache.set(ck, { expiresAt: Date.now() + CACHE_TTL_MS, value: null });
      return undefined;
    }

    const resolved: ResolvedByokKey = {
      apiKey: plaintext,
      baseUrl: row.baseUrlOverride ?? defaultBaseUrl(provider),
      modelOverride: row.modelOverride,
      rowId: row.id,
    };

    this.cache.set(ck, { expiresAt: Date.now() + CACHE_TTL_MS, value: resolved });
    this.bumpLastUsed(row.id);
    return resolved;
  }

  /**
   * Explicit cache eviction. Called from `ByokService.update/remove` would be
   * nice, but we keep the dependency direction one-way: instead we just trust
   * the 60s TTL. Exposed publicly so tests / admin endpoints can force a
   * refresh after a manual key swap.
   */
  invalidate(tenantId: string, provider?: ByokProvider): void {
    if (provider) {
      this.cache.delete(this.cacheKey(tenantId, provider));
      return;
    }
    for (const k of this.cache.keys()) {
      if (k.startsWith(`${tenantId}::`)) this.cache.delete(k);
    }
  }

  private bumpLastUsed(rowId: string): void {
    // fire-and-forget — never block the LLM hot path on an audit write.
    this.prisma.tenantLlmKey
      .update({ where: { id: rowId }, data: { lastUsedAt: new Date() } })
      .catch((err) =>
        this.logger.debug(`lastUsedAt bump skipped for ${rowId}: ${err?.message ?? err}`),
      );
  }
}
