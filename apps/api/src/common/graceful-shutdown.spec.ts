import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGracefulShutdown, drainShutdownHooks, quiesceHttpServer } from './graceful-shutdown';
import { ScratchpadService } from '../modules/agent/runtime/scratchpad.service';

afterEach(() => vi.useRealTimers());

describe('graceful shutdown', () => {
  it('waits for every peer after one drain fails before final memory persistence', async () => {
    const order: string[] = [];
    let complete!: () => void;
    const slow = new Promise<void>(resolve => { complete = resolve; });
    const pending = drainShutdownHooks([
      async () => { throw new Error('private-provider-error'); },
      async () => { await slow; order.push('peer'); },
    ], async () => { order.push('persist'); });
    const outcome = pending.catch(error => error);
    await Promise.resolve(); await Promise.resolve();
    expect(order).toEqual([]);
    complete();
    expect((await outcome).message).toBe('One or more shutdown drains failed');
    expect(order).toEqual(['peer', 'persist']);
  });

  it('coalesces repeated signals and waits for memory, Nest hooks and tracing before exiting', async () => {
    const order: string[] = [];
    let drain!: () => void;
    const drained = new Promise<void>(resolve => { drain = resolve; });
    const exit = vi.fn();
    const close = vi.fn(async () => { order.push('close'); });
    const shutdown = createGracefulShutdown({
      beforeClose: async () => { order.push('drain'); await drained; }, close,
      flushTracing: async () => { order.push('trace'); }, exit,
    });
    const first = shutdown.run('SIGINT');
    expect(shutdown.isStopping()).toBe(true);
    expect(shutdown.run('SIGTERM')).toBe(first);
    await Promise.resolve();
    expect(order).toEqual(['drain']);
    expect(exit).not.toHaveBeenCalled();
    drain(); await first;
    expect(order).toEqual(['drain', 'close', 'trace']);
    expect(close).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('still closes Nest and tracing when a drain hook fails, without logging its secrets', async () => {
    const close = vi.fn(async () => {});
    const flushTracing = vi.fn(async () => {});
    const exit = vi.fn(); const log = vi.fn();
    await createGracefulShutdown({ beforeClose: async () => { throw new Error('secret-database-password'); }, close, flushTracing, exit, log }).run();
    expect(close).toHaveBeenCalledOnce(); expect(flushTracing).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-database-password');
  });

  it('has a hard deadline for a stuck hook and never exits twice if it later resolves', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const hanging = new Promise<void>(resolve => { finish = resolve; });
    const exit = vi.fn(); const flushTracing = vi.fn(async () => {});
    const shutdown = createGracefulShutdown({ close: () => hanging, flushTracing, timeoutMs: 100, exit });
    const pending = shutdown.run();
    await vi.advanceTimersByTimeAsync(100);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    finish(); await pending;
    expect(exit).toHaveBeenCalledTimes(1);
    expect(flushTracing).not.toHaveBeenCalled();
  });

  it('cancels an unfinished HTTP stream after the drain window', async () => {
    const server = createServer((_req, res) => { res.writeHead(200); res.write('pending'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const outgoing = request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port });
    outgoing.on('error', () => {});
    const received = new Promise<void>(resolve => outgoing.once('response', res => { res.on('error', () => {}); res.resume(); resolve(); }));
    outgoing.end(); await received;
    try { await quiesceHttpServer(server, 10); expect(server.listening).toBe(false); }
    finally { outgoing.destroy(); server.closeAllConnections(); server.close(); }
  });

  it('runs real Nest destroy hooks after scratchpad persistence without a real database', async () => {
    const order: string[] = [];
    const db: any = {
      $transaction: async (action: any) => action({
        $queryRaw: async () => [{ workingMemory: [] }],
        conversation: { update: async () => { order.push('persist'); } },
      }),
      conversation: { findUnique: async () => ({ workingMemory: [] }) },
      onModuleDestroy: async () => { order.push('disconnect'); },
    };
    const scratchpad = new ScratchpadService(db);
    await scratchpad.write('conversation-fixture', 'Retain this note across restart.');
    @Module({ providers: [{ provide: 'database', useValue: db }, { provide: ScratchpadService, useValue: scratchpad }] })
    class FixtureModule {}
    const app = await NestFactory.create(FixtureModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    const exit = vi.fn();
    try {
      await createGracefulShutdown({
        beforeClose: async () => { await quiesceHttpServer(app.getHttpServer(), 10); await scratchpad.onModuleDestroy(); },
        close: () => app.close(), flushTracing: async () => { order.push('trace'); }, exit,
      }).run();
      expect(order).toEqual(['persist', 'disconnect', 'trace']);
      expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    } finally { await app.close(); }
  });
});
