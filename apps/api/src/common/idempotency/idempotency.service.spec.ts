import { describe, it, expect, beforeEach } from 'vitest';
import { IdempotencyService } from './idempotency.service';
import { parseTtlMs } from './idempotency.decorator';

/**
 * Hit / miss / expiry — covered with a hand-rolled in-memory Prisma stub.
 * No DB needed; we only care that the service routes through the model.
 */

interface Row {
  id: string;
  tenantId: string;
  endpoint: string;
  idempotencyKey: string;
  statusCode: number;
  responseBodyJson: any;
  createdAt: Date;
  expiresAt: Date;
}

function makeFakePrisma() {
  const rows: Row[] = [];
  const idempotencyKey = {
    findUnique: async ({ where }: any) => {
      const k = where.tenantId_endpoint_idempotencyKey;
      return rows.find(
        (r) =>
          r.tenantId === k.tenantId &&
          r.endpoint === k.endpoint &&
          r.idempotencyKey === k.idempotencyKey,
      ) ?? null;
    },
    upsert: async ({ where, create, update }: any) => {
      const k = where.tenantId_endpoint_idempotencyKey;
      const existing = rows.find(
        (r) =>
          r.tenantId === k.tenantId &&
          r.endpoint === k.endpoint &&
          r.idempotencyKey === k.idempotencyKey,
      );
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      const row: Row = {
        id: 'id-' + (rows.length + 1),
        createdAt: new Date(),
        ...create,
      };
      rows.push(row);
      return row;
    },
    delete: async ({ where }: any) => {
      const i = rows.findIndex((r) => r.id === where.id);
      if (i >= 0) rows.splice(i, 1);
      return { id: where.id };
    },
    deleteMany: async ({ where }: any) => {
      const before = rows.length;
      const lt = where.expiresAt?.lt as Date | undefined;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (lt && rows[i].expiresAt.getTime() < lt.getTime()) rows.splice(i, 1);
      }
      return { count: before - rows.length };
    },
  };
  return { idempotencyKey, _rows: rows };
}

describe('IdempotencyService', () => {
  let prisma: ReturnType<typeof makeFakePrisma>;
  let svc: IdempotencyService;

  beforeEach(() => {
    prisma = makeFakePrisma();
    svc = new IdempotencyService(prisma as any);
  });

  it('miss returns null when no row exists', async () => {
    const hit = await svc.lookup({ tenantId: 't', endpoint: 'e', key: 'k' });
    expect(hit).toBeNull();
  });

  it('store + lookup → cache HIT replays statusCode and body', async () => {
    await svc.store({
      tenantId: 't',
      endpoint: 'POST /jobs',
      key: 'abc',
      statusCode: 201,
      body: { jobId: 'j1' },
      ttlMs: 60_000,
    });
    const hit = await svc.lookup({
      tenantId: 't',
      endpoint: 'POST /jobs',
      key: 'abc',
    });
    expect(hit).not.toBeNull();
    expect(hit!.statusCode).toBe(201);
    expect(hit!.body).toEqual({ jobId: 'j1' });
  });

  it('different tenant with same key → MISS (tenant scoping)', async () => {
    await svc.store({
      tenantId: 't1',
      endpoint: 'e',
      key: 'shared',
      statusCode: 200,
      body: { v: 1 },
      ttlMs: 60_000,
    });
    const hit = await svc.lookup({ tenantId: 't2', endpoint: 'e', key: 'shared' });
    expect(hit).toBeNull();
  });

  it('different endpoint with same key → MISS (endpoint scoping)', async () => {
    await svc.store({
      tenantId: 't',
      endpoint: 'POST /a',
      key: 'k',
      statusCode: 200,
      body: null,
      ttlMs: 60_000,
    });
    const hit = await svc.lookup({ tenantId: 't', endpoint: 'POST /b', key: 'k' });
    expect(hit).toBeNull();
  });

  it('expired row → MISS and is lazily purged', async () => {
    await svc.store({
      tenantId: 't',
      endpoint: 'e',
      key: 'k',
      statusCode: 200,
      body: { ok: true },
      ttlMs: 1, // expires immediately
    });
    // force clock forward by sleeping a tick
    await new Promise((r) => setTimeout(r, 5));
    const hit = await svc.lookup({ tenantId: 't', endpoint: 'e', key: 'k' });
    expect(hit).toBeNull();
    // give the lazy purge promise a tick to settle
    await new Promise((r) => setTimeout(r, 5));
    expect(prisma._rows.length).toBe(0);
  });

  it('re-store within window does NOT overwrite the original body', async () => {
    await svc.store({
      tenantId: 't',
      endpoint: 'e',
      key: 'k',
      statusCode: 200,
      body: { first: true },
      ttlMs: 60_000,
    });
    await svc.store({
      tenantId: 't',
      endpoint: 'e',
      key: 'k',
      statusCode: 500,
      body: { second: true },
      ttlMs: 60_000,
    });
    const hit = await svc.lookup({ tenantId: 't', endpoint: 'e', key: 'k' });
    expect(hit!.body).toEqual({ first: true });
    expect(hit!.statusCode).toBe(200);
  });

  it('purgeExpired removes only past-due rows', async () => {
    await svc.store({
      tenantId: 't', endpoint: 'e', key: 'old', statusCode: 200, body: null, ttlMs: 1,
    });
    await svc.store({
      tenantId: 't', endpoint: 'e', key: 'new', statusCode: 200, body: null, ttlMs: 60_000,
    });
    await new Promise((r) => setTimeout(r, 5));
    const n = await svc.purgeExpired();
    expect(n).toBe(1);
    expect(prisma._rows.find((r) => r.idempotencyKey === 'new')).toBeDefined();
  });
});

describe('parseTtlMs', () => {
  it('defaults to 24h for undefined / invalid', () => {
    expect(parseTtlMs(undefined)).toBe(86_400_000);
    expect(parseTtlMs('garbage')).toBe(86_400_000);
  });

  it('parses suffixes s/m/h/d', () => {
    expect(parseTtlMs('30s')).toBe(30_000);
    expect(parseTtlMs('15m')).toBe(900_000);
    expect(parseTtlMs('2h')).toBe(7_200_000);
    expect(parseTtlMs('7d')).toBe(7 * 86_400_000);
  });

  it('accepts raw ms numbers', () => {
    expect(parseTtlMs(500)).toBe(500);
    expect(parseTtlMs(0)).toBe(86_400_000); // falsy → default
  });
});
