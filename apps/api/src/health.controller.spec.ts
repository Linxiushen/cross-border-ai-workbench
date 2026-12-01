import 'reflect-metadata';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller';
import { PrismaService } from './common/prisma.service';
import { ReplicaPrismaService } from './common/replica-prisma.service';
import { StorageService } from './modules/storage/storage.service';
import { MCPRegistry } from './mcp/mcp.registry';

const db = { $queryRaw: vi.fn() };
const storage = { checkBucket: vi.fn() };
const replicas = { status: () => [] };
const registry = { list: () => [] };
@Module({
  controllers: [HealthController],
  providers: [
    { provide: PrismaService, useValue: db },
    { provide: ReplicaPrismaService, useValue: replicas },
    { provide: StorageService, useValue: storage },
    { provide: MCPRegistry, useValue: registry },
  ],
})
class HealthTestModule {}

beforeEach(() => { db.$queryRaw.mockReset().mockResolvedValue([{ '?column?': 1 }]); storage.checkBucket.mockReset().mockResolvedValue(undefined); });
afterEach(() => vi.useRealTimers());

describe('health dependency contracts over HTTP', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await NestFactory.create(HealthTestModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api/v1');
    await app.init();
  });
  afterAll(async () => { await app?.close(); });

  it('requires successful database and authenticated bucket checks', async () => {
    const result = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
    expect(result.body).toMatchObject({ ready: true, db: { ok: true }, storage: { ok: true } });
    expect(storage.checkBucket).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it.each(['storage', 'db'])('returns 503 on %s failure without exposing raw dependency errors', async (dependency) => {
    const secret = 'postgresql://operator:private-password@database/private-schema';
    (dependency === 'db' ? db.$queryRaw : storage.checkBucket).mockRejectedValue(new Error(secret));
    const ready = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(503);
    expect(ready.body.ready).toBe(false);
    expect(ready.body[dependency]).toMatchObject({ ok: false, detail: 'unavailable' });
    expect(ready.text).not.toContain(secret);
    const aggregate = await request(app.getHttpServer()).get('/api/v1/health').expect(503);
    expect(aggregate.body.status).toBe('degraded');
    expect(aggregate.text).not.toContain(secret);
  });

  it('keeps liveness independent from dependency failures', async () => {
    db.$queryRaw.mockRejectedValue(new Error('offline'));
    storage.checkBucket.mockRejectedValue(new Error('offline'));
    await request(app.getHttpServer()).get('/api/v1/health/live').expect(200, { status: 'live' });
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(storage.checkBucket).not.toHaveBeenCalled();
  });
});

describe('health probe deadlines and concurrency', () => {
  it('bounds responses, reuses an outstanding query after timeout and recovers once it settles', async () => {
    vi.useFakeTimers();
    let settle!: () => void;
    db.$queryRaw.mockImplementation(() => new Promise<void>(resolve => { settle = resolve; }));
    const controller = new HealthController(db as any, replicas as any, storage as any, registry as any);
    const response: any = { status: vi.fn() };
    const first = controller.ready(response);
    const concurrent = controller.ready(response);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await first).toMatchObject({ ready: false, db: { ok: false, detail: 'timeout' } });
    expect(await concurrent).toMatchObject({ ready: false });
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    const later = controller.ready(response);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await later).toMatchObject({ ready: false });
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    settle();
    await vi.advanceTimersByTimeAsync(0);
    db.$queryRaw.mockResolvedValue([]);
    expect(await controller.ready(response)).toMatchObject({ ready: true });
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
