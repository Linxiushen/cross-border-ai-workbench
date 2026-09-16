import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../common/prisma.service';
import {
  ApiTokenScope,
  ApiTokenSummaryDto,
  CreateApiTokenDto,
  CreatedApiTokenDto,
  MAX_TTL_DAYS,
} from './dto/api-token.dto';

/**
 * Format we hand to clients:  `npat_<prefix>_<suffix>`
 *   - `npat_`      literal — disambiguates from JWT (`eyJ…`) and from refresh
 *                  tokens; "n" for Neptune so we don't collide with GitHub's pat_.
 *   - `<prefix>`   8 hex chars, kept in cleartext for display + indexed lookup.
 *   - `<suffix>`   32 hex chars (16 random bytes). Hashed with sha256, never stored.
 *
 * sha256 is fine here — the suffix already has 128 bits of entropy, and tokens
 * are not low-entropy passwords, so we don't need bcrypt/argon work factors.
 */
const TOKEN_PREFIX_TAG = 'npat';
const PREFIX_BYTES = 4; // 4 random bytes = 8 hex chars displayed
const SUFFIX_BYTES = 16; // 16 random bytes = 32 hex chars (the spec value)
const MIN_TTL_DAYS = 1;

/**
 * In-memory cache for "last used" stamps. We don't want every guarded request
 * to write to Postgres just to bump a timestamp, so we coalesce updates: at
 * most one write per token per minute. Loss across restarts is acceptable —
 * "last used" is an audit hint, not a billing fact.
 */
const LAST_USED_FLUSH_INTERVAL_MS = 60 * 1000;

interface VerifiedToken {
  id: string;
  tenantId: string;
  userId: string;
  scopes: string[];
  email: string; // user's email; pulled because guards build a req.user shaped like JWT's
}

@Injectable()
export class ApiTokenService {
  private readonly logger = new Logger(ApiTokenService.name);
  /** Map of tokenId → last time we wrote `lastUsedAt` to the DB. */
  private readonly lastUsedDebounce = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  // ────────────────────────────────────────────────────────────────────
  // Helpers
  // ────────────────────────────────────────────────────────────────────

  /** Hex-encoded sha256 — see the file header for why this is sufficient. */
  private hash(suffix: string): string {
    return createHash('sha256').update(suffix, 'utf8').digest('hex');
  }

  /**
   * Split an inbound bearer string. Returns null on any malformed input so
   * callers can fall through to a generic 401 without leaking which part of
   * the parse failed.
   */
  private parseToken(raw: string): { prefix: string; suffix: string } | null {
    if (!raw || typeof raw !== 'string') return null;
    const parts = raw.trim().split('_');
    if (parts.length !== 3) return null;
    const [tag, prefix, suffix] = parts;
    if (tag !== TOKEN_PREFIX_TAG) return null;
    if (!/^[0-9a-f]{8}$/.test(prefix)) return null;
    if (!/^[0-9a-f]{32}$/.test(suffix)) return null;
    return { prefix, suffix };
  }

  /** Default scopes when the caller passes none — least surprise: read-only. */
  private defaultScopes(): ApiTokenScope[] {
    return ['agent:read', 'tools:read', 'memory:read'];
  }

  private serialise(row: {
    id: string;
    name: string;
    prefix: string;
    hashedToken: string;
    scopes: any;
    lastUsedAt: Date | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
    createdAt: Date;
  }): ApiTokenSummaryDto {
    const now = Date.now();
    const expired = row.expiresAt ? row.expiresAt.getTime() < now : false;
    const status: ApiTokenSummaryDto['status'] = row.revokedAt
      ? 'revoked'
      : expired
        ? 'expired'
        : 'active';
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      // last4 of the hashed value is fine for visual disambiguation — the
      // plaintext suffix is gone, but the hash still uniquely keys the token.
      last4: row.hashedToken.slice(-4),
      scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      status,
    };
  }

  // ────────────────────────────────────────────────────────────────────
  // CRUD called from the controller
  // ────────────────────────────────────────────────────────────────────

  /**
   * Mint a new token. Returns plaintext exactly once; subsequent reads expose
   * only prefix + last4. Conflicting names within a tenant/user are rejected
   * so the list view stays unambiguous.
   */
  async generate(
    tenantId: string,
    userId: string,
    dto: CreateApiTokenDto,
  ): Promise<CreatedApiTokenDto> {
    const scopes = dto.scopes && dto.scopes.length > 0 ? dto.scopes : this.defaultScopes();
    const ttlDays = dto.ttlDays;
    if (ttlDays !== undefined && (ttlDays < MIN_TTL_DAYS || ttlDays > MAX_TTL_DAYS)) {
      throw new BadRequestException(`ttlDays must be between ${MIN_TTL_DAYS} and ${MAX_TTL_DAYS}`);
    }

    const existing = await this.prisma.personalAccessToken.findFirst({
      where: { tenantId, userId, name: dto.name, revokedAt: null },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException(`a token named "${dto.name}" already exists`);
    }

    const prefix = randomBytes(PREFIX_BYTES).toString('hex');
    const suffix = randomBytes(SUFFIX_BYTES).toString('hex');
    const plaintext = `${TOKEN_PREFIX_TAG}_${prefix}_${suffix}`;
    const hashedToken = this.hash(suffix);
    const expiresAt = ttlDays ? new Date(Date.now() + ttlDays * 86_400_000) : null;

    const row = await this.prisma.personalAccessToken.create({
      data: {
        tenantId,
        userId,
        name: dto.name,
        prefix,
        hashedToken,
        scopes: scopes as unknown as any,
        expiresAt,
      },
    });

    this.logger.log(
      `Issued PAT ${row.id} tenant=${tenantId} user=${userId} prefix=${prefix} ttl=${ttlDays ?? 'none'}`,
    );

    return {
      id: row.id,
      token: plaintext,
      prefix: row.prefix,
      last4: suffix.slice(-4),
      scopes,
      name: row.name,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** All non-revoked + recently-revoked tokens for one user, newest first. */
  async list(tenantId: string, userId: string): Promise<ApiTokenSummaryDto[]> {
    const rows = await this.prisma.personalAccessToken.findMany({
      where: { tenantId, userId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((r) => this.serialise(r));
  }

  /**
   * Soft-revoke — sets `revokedAt`. We keep the row so audit + last-used
   * history survives, and so the same hash can't be re-issued.
   */
  async revoke(tenantId: string, userId: string, tokenId: string): Promise<{ revoked: boolean }> {
    const row = await this.prisma.personalAccessToken.findFirst({
      where: { id: tokenId, tenantId, userId },
    });
    if (!row) throw new NotFoundException('token not found');
    if (row.revokedAt) return { revoked: false };
    await this.prisma.personalAccessToken.update({
      where: { id: tokenId },
      data: { revokedAt: new Date() },
    });
    this.logger.log(`Revoked PAT ${tokenId} tenant=${tenantId} user=${userId}`);
    return { revoked: true };
  }

  /**
   * Rotate: revoke the old row and mint a new one with the same name / scopes /
   * TTL semantics. Useful when a client thinks the token may have leaked but
   * the integration is still wanted.
   */
  async rotate(
    tenantId: string,
    userId: string,
    tokenId: string,
  ): Promise<CreatedApiTokenDto> {
    const row = await this.prisma.personalAccessToken.findFirst({
      where: { id: tokenId, tenantId, userId },
    });
    if (!row) throw new NotFoundException('token not found');
    if (row.revokedAt) {
      throw new BadRequestException('token already revoked; create a new one instead');
    }

    const ttlDays = row.expiresAt
      ? Math.max(
          MIN_TTL_DAYS,
          Math.ceil((row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000),
        )
      : undefined;

    // Mark the old one revoked first so the unique-name guard in generate()
    // sees a clean slate. We swap names temporarily to make room.
    const stashName = `${row.name}__rotated_${Date.now()}`;
    await this.prisma.personalAccessToken.update({
      where: { id: tokenId },
      data: { revokedAt: new Date(), name: stashName },
    });

    return this.generate(tenantId, userId, {
      name: row.name,
      scopes: (row.scopes as unknown as ApiTokenScope[]) ?? this.defaultScopes(),
      ttlDays,
    });
  }

  // ────────────────────────────────────────────────────────────────────
  // Guard-side verification
  // ────────────────────────────────────────────────────────────────────

  /**
   * Validate an inbound "Authorization: Token <…>" header and produce the
   * user shape that JWT strategy would have set on req.user. Throws 401 on
   * any failure; the guard surfaces that.
   *
   * Side effect: schedules a (debounced) lastUsedAt bump.
   */
  async verifyForRequest(raw: string): Promise<VerifiedToken> {
    const parsed = this.parseToken(raw);
    if (!parsed) throw new UnauthorizedException('malformed token');

    const candidate = await this.prisma.personalAccessToken.findFirst({
      where: { prefix: parsed.prefix, revokedAt: null },
      include: { user: { select: { id: true, email: true, tenantId: true } } },
    });
    if (!candidate) throw new UnauthorizedException('invalid token');

    const expected = Buffer.from(candidate.hashedToken, 'utf8');
    const actual = Buffer.from(this.hash(parsed.suffix), 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      // Constant-time compare — two prefixes could theoretically collide so we
      // must actually verify the hash, not just trust the prefix lookup.
      throw new UnauthorizedException('invalid token');
    }

    if (candidate.expiresAt && candidate.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('token expired');
    }
    if (!candidate.user) {
      // user gone — defensive; should normally be caught by FK
      throw new UnauthorizedException('owner missing');
    }

    this.scheduleLastUsedBump(candidate.id);

    return {
      id: candidate.id,
      tenantId: candidate.tenantId,
      userId: candidate.userId,
      scopes: Array.isArray(candidate.scopes) ? (candidate.scopes as string[]) : [],
      email: candidate.user.email,
    };
  }

  /**
   * Check that the token has at least one of the requested scopes (or `*`).
   * Returns the matched scope so the guard can record it on req.user.
   */
  hasScope(tokenScopes: string[], required: string[]): string | null {
    if (tokenScopes.includes('*')) return '*';
    for (const want of required) {
      if (tokenScopes.includes(want)) return want;
    }
    return null;
  }

  /**
   * Coalesced lastUsedAt update. Fire-and-forget; never blocks the request.
   * We intentionally swallow DB errors here — failing to record an audit
   * hint must never deny a legitimate request.
   */
  private scheduleLastUsedBump(tokenId: string) {
    const last = this.lastUsedDebounce.get(tokenId) ?? 0;
    const now = Date.now();
    if (now - last < LAST_USED_FLUSH_INTERVAL_MS) return;
    this.lastUsedDebounce.set(tokenId, now);
    // Cap the cache at a reasonable size — protects against unbounded growth
    // if the API somehow sees a flood of unique token IDs.
    if (this.lastUsedDebounce.size > 10_000) {
      const cutoff = now - LAST_USED_FLUSH_INTERVAL_MS * 10;
      for (const [k, v] of this.lastUsedDebounce.entries()) {
        if (v < cutoff) this.lastUsedDebounce.delete(k);
      }
    }
    this.prisma.personalAccessToken
      .update({ where: { id: tokenId }, data: { lastUsedAt: new Date(now) } })
      .catch((err) => this.logger.debug(`lastUsedAt update skipped: ${err?.message ?? err}`));
  }

  // ────────────────────────────────────────────────────────────────────
  // Admin views
  // ────────────────────────────────────────────────────────────────────

  /**
   * Admin: list every PAT across the platform. Optional tenant filter so the
   * Ops console can narrow to a specific customer during an incident.
   */
  async adminListAll(
    callerEmail: string,
    tenantId?: string,
    limit = 200,
  ): Promise<Array<ApiTokenSummaryDto & { tenantId: string; userId: string; userEmail: string | null }>> {
    if (!callerEmail) throw new ForbiddenException('admin email required');
    const rows = await this.prisma.personalAccessToken.findMany({
      where: tenantId ? { tenantId } : {},
      include: { user: { select: { email: true } } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 500),
    });
    return rows.map((r) => ({
      ...this.serialise(r),
      tenantId: r.tenantId,
      userId: r.userId,
      userEmail: r.user?.email ?? null,
    }));
  }
}
