import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';
import { QuotaService } from './quota.service';
import { BillingEventStore } from './event-store.service';
import { expireSafeCreditHolds } from './hold-expiry';

const HOLD_TTL_MINUTES = 15;

/**
 * BillingService — 旧 CreditLedgerEntry 关键路径 + 新 BillingEvent 双写
 *
 * 设计: 事务里写 CreditLedgerEntry（强一致 + balance lock），事务成功后 append 到
 * BillingEventStore。事件写失败不回滚 ledger —— projection 有 catch-up，最坏 replay 即可。
 *
 * 幂等键: 拿 ledgerEntry.id 当 BillingEvent.idempotencyKey，确保同一条 ledger 重试不重复入账。
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly quota: QuotaService,
    private readonly events: BillingEventStore,
  ) {}

  async getBalance(tenantId: string): Promise<number> {
    const last = await this.prisma.creditLedgerEntry.findFirst({
      where: { tenantId },
      orderBy: { id: 'desc' },
      select: { balanceAfter: true },
    });
    return last?.balanceAfter ?? 0;
  }

  async getPricing(featureCode: string): Promise<number> {
    const rule = await this.prisma.pricingRule.findUnique({ where: { featureCode } });
    if (!rule) throw new NotFoundException(`Unknown feature: ${featureCode}`);
    return rule.unitCost;
  }

  async grantGift(tenantId: string, userId: string | null, amount: number, refTag: string) {
    if (amount <= 0) throw new BadRequestException('amount must be positive');
    // Idempotency guard — Stream B: belt-and-suspenders against duplicate signup
    // grants / invite redeems / replayed register calls. The (tenantId, refType)
    // tuple is the natural unique-ish key: a brand-new tenant is created each
    // register, so the only way collision happens is when the same refTag is
    // applied twice to the same tenant — which is exactly what we want to skip.
    const existing = await this.prisma.creditLedgerEntry.findFirst({
      where: { tenantId, refType: refTag, reason: 'gift' },
      orderBy: { id: 'desc' },
    });
    if (existing) {
      this.logger.warn(
        `grantGift skipped — duplicate ref tenant=${tenantId} refTag=${refTag} existingLedger=${existing.id.toString()}`,
      );
      return existing;
    }
    const entry = await this.prisma.$transaction(async (tx) => {
      const balance = await this.balanceWithLock(tx, tenantId);
      return tx.creditLedgerEntry.create({
        data: {
          tenantId,
          userId,
          delta: amount,
          balanceAfter: balance + amount,
          reason: 'gift',
          refType: refTag,
        },
      });
    });
    this.emitEvent({
      tenantId,
      type: 'credit_grant',
      creditsDelta: amount,
      payload: { refTag, ledgerId: entry.id.toString() },
      idempotencyKey: `ledger:${entry.id.toString()}`,
      actorUserId: userId,
      source: 'billing_service',
    });
    return entry;
  }

  /**
   * chargeUsage — post-hoc credit debit for LLM token usage (agent.converse path).
   *
   * Why a separate method instead of createHold + commitHold:
   *   - LLM token unit costs are sub-cent; the hold/commit pattern overhead
   *     (extra row + lock + TTL sweep) costs more than the charge itself.
   *   - We don't know max tokens up-front, so a pessimistic hold would either
   *     reserve too much (false rejections) or too little (defeats the point).
   *   - For premium-tier image / video / listing we keep using createHold so
   *     guarantees match user-visible price.
   *
   * Idempotency: caller supplies refId (e.g. messageId). If a ledger row already
   * exists with the same (tenantId, refType, refId, reason='consume'), return it
   * unchanged — protects against retried streams double-charging.
   *
   * Balance can go negative — that's fine for a sub-cent grace window; nightly
   * reconciliation / next-grant top-up handles it. If you want hard zero-floor,
   * use createHold instead.
   */
  async chargeUsage(input: {
    tenantId: string;
    userId?: string | null;
    credits: number;
    refType: string;
    refId: string;
    metadata?: Record<string, any>;
  }): Promise<{ entry: { id: bigint; balanceAfter: number }; balanceAfter: number }> {
    const { tenantId, userId = null, credits, refType, refId, metadata } = input;
    if (credits <= 0) {
      // Caller computed a 0-credit charge (very short turn) — short-circuit and
      // return current balance so the runtime can still emit billing_charged.
      const balance = await this.getBalance(tenantId);
      return { entry: { id: BigInt(0), balanceAfter: balance }, balanceAfter: balance };
    }
    const dup = await this.prisma.creditLedgerEntry.findFirst({
      where: { tenantId, refType, refId, reason: 'consume' },
      orderBy: { id: 'desc' },
    });
    if (dup) {
      this.logger.debug(
        `chargeUsage skipped duplicate tenant=${tenantId} refType=${refType} refId=${refId} ledger=${dup.id.toString()}`,
      );
      return { entry: { id: dup.id, balanceAfter: dup.balanceAfter }, balanceAfter: dup.balanceAfter };
    }
    const entry = await this.prisma.$transaction(async (tx) => {
      const balance = await this.balanceWithLock(tx, tenantId);
      return tx.creditLedgerEntry.create({
        data: {
          tenantId,
          userId,
          delta: -credits,
          balanceAfter: balance - credits,
          reason: 'consume',
          refType,
          refId,
          ...(metadata ? { metadata: metadata as any } : {}),
        },
      });
    });
    this.emitEvent({
      tenantId,
      type: 'credit_consume',
      creditsDelta: -credits,
      payload: { refType, refId, ledgerId: entry.id.toString(), ...(metadata ?? {}) },
      idempotencyKey: `ledger:${entry.id.toString()}`,
      actorUserId: userId,
      source: 'billing_service',
    });
    return { entry: { id: entry.id, balanceAfter: entry.balanceAfter }, balanceAfter: entry.balanceAfter };
  }

  async createHold(
    tenantId: string,
    amount: number,
    refType: string,
    refId: string,
  ): Promise<{ holdId: string }> {
    if (amount <= 0) throw new BadRequestException('amount must be positive');

    await this.quota.assertWithinDailyCap(tenantId, amount);

    return this.prisma.$transaction(async (tx) => {
      const balance = await this.balanceWithLock(tx, tenantId);
      const heldSum = await this.activeHoldsSum(tx, tenantId);
      const available = balance - heldSum;
      if (available < amount) {
        throw new BadRequestException(
          `Insufficient credits: balance=${balance}, held=${heldSum}, need=${amount}`,
        );
      }
      const hold = await tx.creditHold.create({
        data: {
          tenantId,
          amount,
          refType,
          refId,
          status: 'held',
          expiresAt: new Date(Date.now() + HOLD_TTL_MINUTES * 60_000),
        },
      });
      return { holdId: hold.id };
    });
  }

  async commitHold(holdId: string, actualAmount?: number) {
    if (actualAmount !== undefined && (!Number.isSafeInteger(actualAmount) || actualAmount < 0)) {
      throw new BadRequestException('actualAmount must be a non-negative integer');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      // Discover the tenant without locking, then consistently lock tenant ->
      // hold. No billing path holding a hold row subsequently locks a tenant.
      // revertHold/expiry only CAS the hold row, so they cannot invert this order.
      const candidate = await tx.creditHold.findUnique({ where: { id: holdId } });
      if (!candidate) throw new NotFoundException('hold not found');
      const balance = await this.balanceWithLock(tx, candidate.tenantId);
      await tx.$queryRaw`SELECT id FROM credit_holds WHERE id = ${holdId}::uuid FOR UPDATE`;
      const hold = await tx.creditHold.findUnique({ where: { id: holdId } });
      if (!hold) throw new NotFoundException('hold not found');
      if (hold.status === 'committed') {
        // Exact hold metadata is authoritative. Legacy references can cover
        // several historical holds/debits, so never guess their association.
        let entry = await tx.creditLedgerEntry.findFirst({
          where: { tenantId: hold.tenantId, reason: 'consume', metadata: { path: ['holdId'], equals: holdId } },
          orderBy: { id: 'desc' },
        });
        if (!entry) {
          const reference = { tenantId: hold.tenantId, refType: hold.refType, refId: hold.refId };
          const committedHolds = await tx.creditHold.count({ where: { ...reference, status: 'committed' } });
          const legacy = committedHolds === 1 ? await tx.creditLedgerEntry.findMany({
            where: { ...reference, reason: 'consume', metadata: { equals: Prisma.DbNull } },
            orderBy: { id: 'desc' }, take: 2,
          }) : [];
          if (legacy.length === 1) entry = legacy[0];
        }
        if (!entry) throw new BadRequestException('committed hold has no matching ledger entry; reconciliation required');
        return { entry, hold, charge: -entry.delta };
      }
      if (hold.status !== 'held') throw new BadRequestException(`hold status=${hold.status}`);

      const charge = actualAmount ?? hold.amount;
      if (charge > hold.amount) {
        throw new BadRequestException('actualAmount cannot exceed hold amount');
      }

      const entry = await tx.creditLedgerEntry.create({
        data: {
          tenantId: hold.tenantId,
          delta: -charge,
          balanceAfter: balance - charge,
          reason: 'consume',
          refType: hold.refType,
          refId: hold.refId,
          metadata: { holdId },
        },
      });
      await tx.creditHold.update({
        where: { id: holdId },
        data: { status: 'committed' },
      });
      await this.quota.accumulate(tx, hold.tenantId, charge);
      return { entry, hold, charge };
    }, { maxWait: 15_000, timeout: 30_000 });
    this.emitEvent({
      tenantId: result.hold.tenantId,
      type: 'credit_consume',
      creditsDelta: -result.charge,
      payload: {
        holdId,
        refType: result.hold.refType,
        refId: result.hold.refId,
        ledgerId: result.entry.id.toString(),
      },
      idempotencyKey: `ledger:${result.entry.id.toString()}`,
      source: 'billing_service',
    });
    return result;
  }

  async getQuotaStatus(tenantId: string) {
    return this.quota.getStatus(tenantId);
  }

  async revertHold(holdId: string, reason = 'revert') {
    return this.prisma.creditHold.updateMany({
      where: { id: holdId, status: 'held' },
      data: { status: 'reverted' },
    });
  }

  /**
   * 退款: 回写 credits + 写 refund 事件。amountCents = 同时入账的现金退款（可空）。
   * 注意 ledgerEntry.id 既做幂等键，外层 refundId 又做 payload 用以追溯。
   */
  async refund(input: {
    tenantId: string;
    credits?: number;
    amountCents?: number;
    refundId: string;
    reason: string;
    actorUserId?: string | null;
  }) {
    const { tenantId, credits = 0, amountCents = 0, refundId, reason, actorUserId } = input;
    if (credits <= 0 && amountCents <= 0) {
      throw new BadRequestException('refund must affect credits or amount');
    }
    let entryId: string | null = null;
    if (credits > 0) {
      const entry = await this.prisma.$transaction(async (tx) => {
        const balance = await this.balanceWithLock(tx, tenantId);
        return tx.creditLedgerEntry.create({
          data: {
            tenantId,
            delta: credits,
            balanceAfter: balance + credits,
            reason: 'refund',
            refType: 'refund',
            metadata: { refundId, reason },
          },
        });
      });
      entryId = entry.id.toString();
    }
    await this.events.append({
      tenantId,
      type: 'refund',
      creditsDelta: credits > 0 ? credits : null,
      amountCents: amountCents > 0 ? -amountCents : null,
      payload: { refundId, reason, ledgerId: entryId },
      idempotencyKey: `refund:${refundId}`,
      actorUserId: actorUserId ?? null,
      source: 'billing_service',
    });
    return { refundId, credits, amountCents, ledgerId: entryId };
  }

  /**
   * append 一个 BillingEvent — fire-and-forget；失败只记 log，靠 projection catch-up 补偿。
   * 这是双写的"软"半：业务正确性靠事务里的 CreditLedgerEntry 保证。
   */
  private emitEvent(input: Parameters<BillingEventStore['append']>[0]) {
    this.events.append(input).catch((e) => {
      this.logger.error(`event append failed type=${input.type} key=${input.idempotencyKey}: ${e.message}`);
    });
  }

  async expireOldHolds(tenantId?: string) {
    const count = await expireSafeCreditHolds(this.prisma, tenantId);
    if (count > 0) {
      this.logger.warn(`Expired ${count} stale credit holds`);
    }
    return count;
  }

  async listLedger(tenantId: string, limit = 50, cursor?: bigint) {
    return this.prisma.creditLedgerEntry.findMany({
      where: { tenantId, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
    });
  }

  private async balanceWithLock(tx: Prisma.TransactionClient, tenantId: string): Promise<number> {
    // A tenant row is stable even for an empty ledger. Locking only the latest
    // ledger row lets waiting transactions read a superseded balance row.
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
    const rows = await tx.$queryRaw<Array<{ balance_after: number }>>`
      SELECT balance_after FROM credit_ledger
      WHERE tenant_id = ${tenantId}::uuid
      ORDER BY id DESC
      LIMIT 1
      FOR UPDATE
    `;
    return rows[0]?.balance_after ?? 0;
  }

  private async activeHoldsSum(tx: Prisma.TransactionClient, tenantId: string): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ s: bigint | null }>>`
      SELECT COALESCE(SUM(amount), 0)::bigint AS s FROM credit_holds
      WHERE tenant_id = ${tenantId}::uuid AND status = 'held'
    `;
    return Number(rows[0]?.s ?? 0);
  }
}
