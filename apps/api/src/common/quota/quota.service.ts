import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';

/**
 * QuotaService — per-tenant per-target rolling-window rate limiter.
 *
 * Storage layout (ToolQuotaPolicy):
 *   tenantId + target (unique)
 *   windowSeconds      → length of the rolling window
 *   maxCalls           → upper bound within the window
 *   currentWindow Json → rolling bucket: `{ start: epochMs, count: number }`
 *
 * Algorithm (cheap, single-row write):
 *   1. Fetch policy row.
 *   2. If `now - start >= windowSeconds*1000` → reset bucket to (now, 1).
 *   3. Else if `count < maxCalls` → bump count.
 *   4. Else → record a QuotaViolation row and deny.
 *
 * Trade-offs:
 *   - This is a fixed-bursty window (not true sliding), tracked per row. Two
 *     concurrent racers can briefly over-shoot by one or two — fine for tool
 *     governance, not for billing-critical hard caps.
 *   - currentWindow is denormalized JSON to keep ToolQuotaPolicy a single row
 *     per (tenant, target) and avoid an explosion of high-write counter rows.
 */
@Injectable()
export class QuotaService {
  private readonly logger = new Logger(QuotaService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Atomically reserve a single call against (tenantId, target).
   * Returns `{ allowed, policy, remaining }` — when `allowed=false` the
   * interceptor turns it into HTTP 429 and we log a QuotaViolation.
   */
  async tryConsume(tenantId: string, target: string): Promise<{
    allowed: boolean;
    remaining: number;
    maxCalls: number;
    windowSeconds: number;
    resetAt: Date;
  } | null> {
    const policy = await this.prisma.toolQuotaPolicy.findUnique({
      where: { tenantId_target: { tenantId, target } },
    });
    if (!policy) return null; // open-by-default

    const now = Date.now();
    const windowMs = policy.windowSeconds * 1000;
    const cur = parseWindow(policy.currentWindow);
    const start = cur.start ?? 0;
    const count = cur.count ?? 0;

    if (now - start >= windowMs) {
      // window expired → reset
      await this.prisma.toolQuotaPolicy.update({
        where: { id: policy.id },
        data: { currentWindow: { start: now, count: 1 } as Prisma.JsonObject },
      });
      return {
        allowed: true,
        remaining: Math.max(0, policy.maxCalls - 1),
        maxCalls: policy.maxCalls,
        windowSeconds: policy.windowSeconds,
        resetAt: new Date(now + windowMs),
      };
    }

    if (count < policy.maxCalls) {
      await this.prisma.toolQuotaPolicy.update({
        where: { id: policy.id },
        data: {
          currentWindow: { start, count: count + 1 } as Prisma.JsonObject,
        },
      });
      return {
        allowed: true,
        remaining: Math.max(0, policy.maxCalls - (count + 1)),
        maxCalls: policy.maxCalls,
        windowSeconds: policy.windowSeconds,
        resetAt: new Date(start + windowMs),
      };
    }

    // Denied — record a violation. Up-sert-style aggregate so repeated denies
    // bump `attemptCount` rather than spamming new rows in the same minute.
    await this.recordViolation(tenantId, target);
    return {
      allowed: false,
      remaining: 0,
      maxCalls: policy.maxCalls,
      windowSeconds: policy.windowSeconds,
      resetAt: new Date(start + windowMs),
    };
  }

  /** Best-effort write of a denied call to QuotaViolation. */
  private async recordViolation(tenantId: string, target: string) {
    try {
      // Aggregate by (tenantId, target, deniedAt-minute) to avoid 1000s of
      // duplicate rows when a misbehaving client retries in a tight loop.
      const minute = floorToMinute(new Date());
      const existing = await this.prisma.quotaViolation.findFirst({
        where: { tenantId, target, deniedAt: minute },
      });
      if (existing) {
        await this.prisma.quotaViolation.update({
          where: { id: existing.id },
          data: { attemptCount: { increment: 1 } },
        });
      } else {
        await this.prisma.quotaViolation.create({
          data: { tenantId, target, deniedAt: minute, attemptCount: 1 },
        });
      }
    } catch (err: any) {
      this.logger.warn(`quota violation record failed: ${err?.message}`);
    }
  }

  // ─── Admin-facing helpers ──────────────────────────────────────────────

  listPolicies(opts: { tenantId?: string; target?: string; limit?: number } = {}) {
    const { tenantId, target, limit = 100 } = opts;
    return this.prisma.toolQuotaPolicy.findMany({
      where: {
        ...(tenantId ? { tenantId } : {}),
        ...(target ? { target } : {}),
      },
      orderBy: [{ tenantId: 'asc' }, { target: 'asc' }],
      take: Math.min(limit, 500),
    });
  }

  async upsertPolicy(input: {
    tenantId: string;
    target: string;
    windowSeconds: number;
    maxCalls: number;
  }) {
    const { tenantId, target, windowSeconds, maxCalls } = input;
    if (windowSeconds <= 0 || maxCalls <= 0) {
      throw new Error('windowSeconds and maxCalls must be positive');
    }
    return this.prisma.toolQuotaPolicy.upsert({
      where: { tenantId_target: { tenantId, target } },
      create: {
        tenantId,
        target,
        windowSeconds,
        maxCalls,
        currentWindow: { start: Date.now(), count: 0 } as Prisma.JsonObject,
      },
      update: {
        windowSeconds,
        maxCalls,
      },
    });
  }

  async deletePolicy(id: string) {
    await this.prisma.toolQuotaPolicy.delete({ where: { id } });
    return { deleted: true };
  }

  async resetWindow(id: string) {
    return this.prisma.toolQuotaPolicy.update({
      where: { id },
      data: { currentWindow: { start: Date.now(), count: 0 } as Prisma.JsonObject },
    });
  }

  listViolations(opts: { tenantId?: string; target?: string; limit?: number } = {}) {
    const { tenantId, target, limit = 100 } = opts;
    return this.prisma.quotaViolation.findMany({
      where: {
        ...(tenantId ? { tenantId } : {}),
        ...(target ? { target } : {}),
      },
      orderBy: { deniedAt: 'desc' },
      take: Math.min(limit, 500),
    });
  }

  /** Aggregate counts grouped by target, used by the admin dashboard. */
  async violationStats(sinceHours = 24) {
    const since = new Date(Date.now() - sinceHours * 3_600_000);
    const rows = await this.prisma.quotaViolation.groupBy({
      by: ['target'],
      where: { deniedAt: { gte: since } },
      _sum: { attemptCount: true },
      orderBy: { _sum: { attemptCount: 'desc' } },
      take: 20,
    });
    return rows.map((r) => ({
      target: r.target,
      attempts: r._sum.attemptCount ?? 0,
    }));
  }
}

function parseWindow(raw: unknown): { start?: number; count?: number } {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const start = typeof obj.start === 'number' ? obj.start : undefined;
  const count = typeof obj.count === 'number' ? obj.count : undefined;
  return { start, count };
}

function floorToMinute(d: Date): Date {
  return new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      0,
      0,
    ),
  );
}
