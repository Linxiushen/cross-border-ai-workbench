import { Injectable, Logger, ConflictException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { WebhookService } from '../webhook/webhook.service';

export type BillingEventInput = {
  tenantId: string;
  type:
    | 'credit_grant'
    | 'credit_consume'
    | 'credit_hold'
    | 'credit_release'
    | 'invoice_issued'
    | 'invoice_paid'
    | 'refund'
    | 'adjustment';
  amountCents?: number | null;
  creditsDelta?: number | null;
  payload?: Record<string, any>;
  idempotencyKey?: string | null;
  actorUserId?: string | null;
  source?: string;
};

/**
 * BillingEventStore — append-only ledger.
 *
 * 真相在事件里：任何账户状态都是事件序列的 fold 结果。
 * 任何余额纠纷 → 重放即可还原历史。
 *
 * 不变量:
 *   1. 事件**只追加**，不更新，不删除（rollback 走 RDS PITR 或写一条 adjustment 事件）
 *   2. seq 自增 — 全局顺序，replay 用
 *   3. (tenantId, idempotencyKey) 唯一 — 重试/客户端重复提交不重复入账
 *   4. 余额表是缓存（projection），可随时丢弃 + 重建
 *
 * 替代 CreditLedgerEntry 的关系:
 *   - CreditLedgerEntry 是上一代设计：每条都带 balanceAfter，新写需要先读 balance + lock
 *   - BillingEvent 解耦了写路径和读路径，写**不锁余额**
 *   - 现在两者并存（保守迁移）：billing 关键路径双写，新代码读 projection
 */
@Injectable()
export class BillingEventStore {
  private readonly logger = new Logger(BillingEventStore.name);
  // outbox: 哪些 billing 事件类型需要发到 webhook（订阅了 billing.* 的 tenant 会收到）
  private static readonly OUTBOX_TYPES = new Set([
    'credit_grant',
    'invoice_issued',
    'invoice_paid',
    'refund',
    'adjustment',
  ]);

  constructor(
    private readonly prisma: PrismaService,
    // @Optional 因为单测里手 new 构造不传 webhooks
    @Optional() private readonly webhooks?: WebhookService,
  ) {}

  /** Append 一个事件。返回写入的 seq（用于回执 / outbox）。*/
  async append(input: BillingEventInput): Promise<{ seq: bigint; deduped: boolean }> {
    if (input.amountCents == null && input.creditsDelta == null) {
      throw new BadRequestException('event must affect amount or credits');
    }
    try {
      const row = await this.prisma.billingEvent.create({
        data: {
          tenantId: input.tenantId,
          type: input.type,
          amountCents: input.amountCents ?? null,
          creditsDelta: input.creditsDelta ?? null,
          payload: input.payload ?? {},
          idempotencyKey: input.idempotencyKey ?? null,
          actorUserId: input.actorUserId ?? null,
          source: input.source ?? 'system',
        },
      });
      // 同事务 best-effort 把 projection 拉一下；失败不抛（projector 定时也会拉）。
      this.applyToProjection(input.tenantId, row.seq, row).catch((e) =>
        this.logger.warn(`projection sync failed seq=${row.seq}: ${e.message}`),
      );
      // outbox: 派发到 webhook 订阅（仅白名单类型，不带 PII）
      this.dispatchOutbox(row).catch((e) =>
        this.logger.warn(`outbox dispatch failed seq=${row.seq}: ${e.message}`),
      );
      return { seq: row.seq, deduped: false };
    } catch (e: any) {
      // unique violation on (tenantId, idempotencyKey) — already recorded
      if (e?.code === 'P2002' && input.idempotencyKey) {
        const existing = await this.prisma.billingEvent.findFirst({
          where: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey },
          select: { seq: true },
        });
        if (existing) return { seq: existing.seq, deduped: true };
      }
      throw e;
    }
  }

  /**
   * Outbox dispatcher — 把 billing 事件转成 webhook 事件投递。
   * 事件名空间: billing.<type> (例: billing.invoice_paid)。
   * 只挑 OUTBOX_TYPES 白名单 —— 内部记账动作 (hold/release) 不外发。
   */
  private async dispatchOutbox(ev: any) {
    if (!this.webhooks) return; // 单测里没 webhook 模块
    if (!BillingEventStore.OUTBOX_TYPES.has(ev.type)) return;
    const eventName = `billing.${ev.type}`;
    await this.webhooks.emit(ev.tenantId, eventName, {
      seq: ev.seq.toString(),
      type: ev.type,
      amountCents: ev.amountCents,
      creditsDelta: ev.creditsDelta,
      // 复制 payload 但剥掉内部字段（不外发 ledgerId 之类的实现细节）
      payload: redactInternal(ev.payload ?? {}),
      createdAt: ev.createdAt instanceof Date ? ev.createdAt.toISOString() : ev.createdAt,
    });
  }

  /** 把单条事件应用到 BillingBalance 上 — 原子 upsert + delta */
  private async applyToProjection(tenantId: string, seq: bigint, ev: any) {
    const creditsDelta = ev.creditsDelta ?? 0;
    const moneyDelta = (ev.amountCents ?? 0) > 0 ? ev.amountCents : 0;
    await this.prisma.$executeRaw`
      INSERT INTO billing_balances (tenant_id, credits_balance, lifetime_cents, last_seq, updated_at)
      VALUES (${tenantId}::uuid, ${creditsDelta}, ${moneyDelta}, ${seq}, NOW())
      ON CONFLICT (tenant_id) DO UPDATE
        SET credits_balance = billing_balances.credits_balance + ${creditsDelta},
            lifetime_cents  = billing_balances.lifetime_cents  + ${moneyDelta},
            last_seq        = GREATEST(billing_balances.last_seq, ${seq}),
            updated_at      = NOW()
        WHERE billing_balances.last_seq < ${seq}
    `;
  }

  /** 余额（读 projection；如果 projection 落后于事件，再 catch-up） */
  async getBalance(tenantId: string): Promise<{ credits: number; lifetimeCents: number; lastSeq: bigint }> {
    let bal = await this.prisma.billingBalance.findUnique({ where: { tenantId } });
    if (!bal) bal = { tenantId, creditsBalance: 0, lifetimeCents: 0n, lastSeq: 0n, updatedAt: new Date() } as any;
    // catch-up：projection 可能落后（applyToProjection fire-and-forget 失败时）
    const newer = await this.prisma.billingEvent.findMany({
      where: { tenantId, seq: { gt: bal!.lastSeq } },
      orderBy: { seq: 'asc' },
      take: 100,
    });
    if (newer.length) {
      for (const ev of newer) await this.applyToProjection(tenantId, ev.seq, ev);
      bal = await this.prisma.billingBalance.findUnique({ where: { tenantId } });
    }
    return {
      credits: bal!.creditsBalance,
      lifetimeCents: Number(bal!.lifetimeCents),
      lastSeq: bal!.lastSeq,
    };
  }

  /**
   * 全量重放：把 BillingBalance 重置为 0 然后按 seq 顺序累加。
   * 用法: 怀疑 projection 漂移 / 升级算法 / 审计核对
   * 注意: 这会短暂让 balance 读到旧值；生产建议在低峰跑或写入小镜像表后 swap
   */
  async replay(tenantId: string): Promise<{ tenantId: string; eventsApplied: number; credits: number }> {
    await this.prisma.$executeRaw`
      INSERT INTO billing_balances (tenant_id, credits_balance, lifetime_cents, last_seq, updated_at)
      VALUES (${tenantId}::uuid, 0, 0, 0, NOW())
      ON CONFLICT (tenant_id) DO UPDATE
        SET credits_balance = 0, lifetime_cents = 0, last_seq = 0, updated_at = NOW()
    `;
    let cursor = 0n;
    let applied = 0;
    while (true) {
      const batch = await this.prisma.billingEvent.findMany({
        where: { tenantId, seq: { gt: cursor } },
        orderBy: { seq: 'asc' },
        take: 1000,
      });
      if (!batch.length) break;
      for (const ev of batch) {
        await this.applyToProjection(tenantId, ev.seq, ev);
        cursor = ev.seq;
        applied++;
      }
    }
    const bal = await this.prisma.billingBalance.findUnique({ where: { tenantId } });
    return { tenantId, eventsApplied: applied, credits: bal?.creditsBalance ?? 0 };
  }

  /** 审计:列出最近 N 条事件，方便人工 diff */
  async tail(tenantId: string, limit = 50) {
    const rows = await this.prisma.billingEvent.findMany({
      where: { tenantId },
      orderBy: { seq: 'desc' },
      take: Math.min(limit, 500),
    });
    return rows.map((r) => ({
      seq: r.seq.toString(),
      type: r.type,
      amountCents: r.amountCents,
      creditsDelta: r.creditsDelta,
      payload: r.payload,
      source: r.source,
      createdAt: r.createdAt,
    }));
  }

  /** 报表: 按事件类型聚合的资金/credits 流 */
  async aggregate(tenantId: string, sinceDays = 30) {
    const since = new Date(Date.now() - sinceDays * 86400_000);
    const rows = await this.prisma.billingEvent.groupBy({
      by: ['type'],
      where: { tenantId, createdAt: { gte: since } },
      _sum: { amountCents: true, creditsDelta: true },
      _count: { _all: true },
    });
    return {
      tenantId,
      sinceDays,
      byType: rows.map((r) => ({
        type: r.type,
        count: r._count._all,
        sumAmountCents: r._sum.amountCents ?? 0,
        sumCreditsDelta: r._sum.creditsDelta ?? 0,
      })),
    };
  }
}

// 内部字段不外发到客户 webhook（防止他们写代码依赖内部 ID 格式）
function redactInternal(payload: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'ledgerId' || k === 'refTag' || k.startsWith('_')) continue;
    out[k] = v;
  }
  return out;
}
