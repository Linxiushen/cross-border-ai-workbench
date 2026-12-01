import { describe, expect, it, vi } from 'vitest';
import { positiveBigInt } from './positive-bigint';
import { BillingController } from '../modules/billing/billing.controller';
import { AuditController } from '../modules/audit/audit.controller';
import { QueueController } from '../modules/queue/queue.controller';

describe('decimal PostgreSQL ID boundary', () => {
  it.each(['', '0', '-1', '+1', ' 1', '1 ', '1.2', '1e3', '0xff', '01', '9223372036854775808', '9'.repeat(1000)])('rejects malformed or out-of-range input: %s', raw => {
    expect(() => positiveBigInt(raw)).toThrow();
  });

  it('keeps IDs above Number precision exact', () => {
    expect(positiveBigInt('9007199254740993')).toBe(9007199254740993n);
    expect(positiveBigInt('9223372036854775807')).toBe(9223372036854775807n);
  });

  it('rejects invalid public cursors/replay IDs before any database call', async () => {
    const listLedger = vi.fn(); const list = vi.fn(); const replay = vi.fn();
    const user = { tenantId: 'tenant', userId: 'user', email: 'test@example.com' };
    await expect(new BillingController({ listLedger } as any).ledger(user, 'invalid')).rejects.toMatchObject({ status: 400 });
    await expect(new AuditController({ list } as any).list(user, undefined, '-1')).rejects.toMatchObject({ status: 400 });
    await expect(new QueueController({ replay } as any).replay('9223372036854775808')).rejects.toMatchObject({ status: 400 });
    expect(listLedger).not.toHaveBeenCalled(); expect(list).not.toHaveBeenCalled(); expect(replay).not.toHaveBeenCalled();
  });
});
