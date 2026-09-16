import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma.service';

export interface IdempotencyHit {
  statusCode: number;
  body: any;
  createdAt: Date;
  expiresAt: Date;
}

export interface IdempotencyLookupArgs {
  tenantId: string;
  endpoint: string;
  key: string;
}

export interface IdempotencyStoreArgs extends IdempotencyLookupArgs {
  statusCode: number;
  body: any;
  ttlMs: number;
}

/**
 * IdempotencyService — small wrapper around the `IdempotencyKey` Prisma model.
 *
 * Storage layout (see schema.prisma → model IdempotencyKey):
 *   PK = (tenantId, endpoint, idempotencyKey)  → @@unique
 *   expiresAt < now() ⇒ treated as "miss" (and lazily purged)
 *
 * The middleware path is intentionally chatty (3 queries worst case) — we
 * prefer correctness over micro-perf. Production traffic on dedup'd endpoints
 * is tiny relative to read-side traffic.
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Lookup an existing cached response. Returns null on miss / expired. */
  async lookup(args: IdempotencyLookupArgs): Promise<IdempotencyHit | null> {
    const row = await this.prisma.idempotencyKey.findUnique({
      where: {
        tenantId_endpoint_idempotencyKey: {
          tenantId: args.tenantId,
          endpoint: args.endpoint,
          idempotencyKey: args.key,
        },
      },
    });
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) {
      // Lazy purge: cheap and keeps the unique slot free for the next call.
      this.prisma.idempotencyKey
        .delete({ where: { id: row.id } })
        .catch((e) => this.logger.warn(`lazy purge failed: ${e?.message ?? e}`));
      return null;
    }
    return {
      statusCode: row.statusCode,
      body: row.responseBodyJson as any,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  }

  /**
   * Persist the result of the first execution. Uses upsert so two racing
   * requests both succeed (the interceptor's in-flight gate keeps them
   * from double-executing the handler — this is the persistence backstop).
   */
  async store(args: IdempotencyStoreArgs): Promise<void> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + args.ttlMs);
    try {
      await this.prisma.idempotencyKey.upsert({
        where: {
          tenantId_endpoint_idempotencyKey: {
            tenantId: args.tenantId,
            endpoint: args.endpoint,
            idempotencyKey: args.key,
          },
        },
        create: {
          tenantId: args.tenantId,
          endpoint: args.endpoint,
          idempotencyKey: args.key,
          statusCode: args.statusCode,
          responseBodyJson: args.body ?? null,
          expiresAt,
        },
        update: {
          // Only refresh expiresAt — keep the original body so callers
          // ALWAYS see the same response within the window.
          expiresAt,
        },
      });
    } catch (e: any) {
      this.logger.warn(`idempotency store failed: ${e?.message ?? e}`);
    }
  }

  /** Test-helper / cron: hard-purge expired rows. */
  async purgeExpired(now: Date = new Date()): Promise<number> {
    const r = await this.prisma.idempotencyKey.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    return r.count;
  }
}
