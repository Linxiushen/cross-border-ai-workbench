import { afterEach, describe, it, expect, vi } from 'vitest';
import { ScratchpadService } from './scratchpad.service';

// 无 prisma 注入 → 纯内存模式（hydrate noop）
function svc() { return new ScratchpadService(undefined as any); }

const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';

function entry(note: string, id?: string) {
  return { ...(id ? { id } : {}), ts: Date.now(), note };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/** Minimal transactional Prisma fake. Transactions are serialized like a row lock. */
function database(initial: any[] = []) {
  let workingMemory = clone(initial);
  let transactionTail = Promise.resolve();
  let pauseNextRead: Promise<void> | undefined;
  let pauseNextTransaction: Promise<void> | undefined;

  const conversation = {
    findUnique: vi.fn(async () => {
      const snapshot = clone(workingMemory);
      if (pauseNextRead) {
        const pause = pauseNextRead;
        pauseNextRead = undefined;
        await pause;
      }
      return { workingMemory: snapshot };
    }),
  };
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: CONVERSATION_ID, workingMemory: clone(workingMemory) }]),
    conversation: {
      update: vi.fn(async ({ data }: any) => {
        workingMemory = clone(data.workingMemory);
        return { id: CONVERSATION_ID, workingMemory: clone(workingMemory) };
      }),
    },
  };
  const prisma = {
    conversation,
    $transaction: vi.fn((operation: (client: typeof tx) => Promise<unknown>) => {
      const run = transactionTail.then(async () => {
        if (pauseNextTransaction) {
          const pause = pauseNextTransaction;
          pauseNextTransaction = undefined;
          await pause;
        }
        return operation(tx);
      });
      transactionTail = run.then(() => undefined, () => undefined);
      return run;
    }),
  };
  return {
    prisma,
    tx,
    get memory() { return clone(workingMemory); },
    set memory(value: any[]) { workingMemory = clone(value); },
    pauseRead(pause: Promise<void>) { pauseNextRead = pause; },
    pauseNext(pause: Promise<void>) { pauseNextTransaction = pause; },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ScratchpadService — 工作记忆', () => {
  it('write + readSync', async () => {
    const s = svc();
    await s.write('conv-1', 'tried X, failed', ['attempt']);
    const list = s.readSync('conv-1');
    expect(list).toHaveLength(1);
    expect(list[0].note).toBe('tried X, failed');
    expect(list[0].tags).toEqual(['attempt']);
  });

  it('空 conversationId 不写', async () => {
    const s = svc();
    const r = await s.write('', 'note');
    expect(r.entries).toBe(0);
  });

  it('FIFO 上限 50 条', async () => {
    const s = svc();
    for (let i = 0; i < 60; i++) await s.write('c', `note ${i}`);
    const list = s.readSync('c');
    expect(list.length).toBe(50);
    // 最早的被挤掉
    expect(list[0].note).toBe('note 10');
    expect(list[49].note).toBe('note 59');
  });

  it('note 截断到 500 字', async () => {
    const s = svc();
    await s.write('c', 'x'.repeat(1000));
    expect(s.readSync('c')[0].note.length).toBe(500);
  });

  it('read 按 tag 过滤', async () => {
    const s = svc();
    await s.write('c', 'a', ['x']);
    await s.write('c', 'b', ['y']);
    await s.write('c', 'c', ['x', 'y']);
    const x = await s.read('c', 'x');
    expect(x.map((e) => e.note).sort()).toEqual(['a', 'c']);
  });

  it('renderForSystemPrompt 空时返回空串', () => {
    const s = svc();
    expect(s.renderForSystemPrompt('empty')).toBe('');
  });

  it('renderForSystemPrompt 渲染最近 20 条', async () => {
    const s = svc();
    for (let i = 0; i < 30; i++) await s.write('c', `n${i}`);
    const rendered = s.renderForSystemPrompt('c');
    expect(rendered).toContain('Working memory');
    expect(rendered).toContain('n29');
    expect(rendered).not.toContain('n5'); // 超出最近 20
  });

  it('clear 清空', async () => {
    const s = svc();
    await s.write('c', 'note');
    const r = await s.clear('c');
    expect(r.cleared).toBe(1);
    expect(s.readSync('c')).toHaveLength(0);
  });

  it('tags 上限 5 个', async () => {
    const s = svc();
    await s.write('c', 'note', ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(s.readSync('c')[0].tags!.length).toBe(5);
  });

  it('stats 报告活跃会话数', async () => {
    const s = svc();
    await s.write('c1', 'a');
    await s.write('c2', 'b');
    const st = s.stats();
    expect(st.activeConversations).toBe(2);
    expect(st.totalEntries).toBe(2);
  });

  it('retries hydration after a transient read failure', async () => {
    const db = database([entry('persisted')]);
    db.prisma.conversation.findUnique
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValueOnce({ workingMemory: [entry('persisted')] });
    const s = new ScratchpadService(db.prisma as any);

    expect(await s.read(CONVERSATION_ID)).toEqual([]);
    expect((await s.read(CONVERSATION_ID)).map((item) => item.note)).toEqual(['persisted']);
    expect(db.prisma.conversation.findUnique).toHaveBeenCalledTimes(2);
  });

  it('refreshes from another replica at the start of the next turn', async () => {
    const db = database([entry('existing', 'existing')]);
    const first = new ScratchpadService(db.prisma as any);
    const second = new ScratchpadService(db.prisma as any);

    await second.ensureHydrated(CONVERSATION_ID);
    expect(second.readSync(CONVERSATION_ID).map((item) => item.note)).toEqual(['existing']);

    await first.write(CONVERSATION_ID, 'from first replica');
    await (first as any).flush(CONVERSATION_ID);
    await second.ensureHydrated(CONVERSATION_ID);

    expect(second.readSync(CONVERSATION_ID).map((item) => item.note)).toEqual([
      'existing',
      'from first replica',
    ]);
  });

  it('does not duplicate legacy entries without ids across turn refreshes', async () => {
    const db = database([entry('legacy entry')]);
    const s = new ScratchpadService(db.prisma as any);

    await s.ensureHydrated(CONVERSATION_ID);
    await s.ensureHydrated(CONVERSATION_ID);

    expect(s.readSync(CONVERSATION_ID).map((item) => item.note)).toEqual(['legacy entry']);
    expect(db.prisma.conversation.findUnique).toHaveBeenCalledTimes(2);
  });

  it('does not resurrect scratchpad entries cleared by another replica', async () => {
    const db = database([entry('removed elsewhere', 'removed')]);
    const s = new ScratchpadService(db.prisma as any);

    await s.ensureHydrated(CONVERSATION_ID);
    db.memory = [];
    await s.ensureHydrated(CONVERSATION_ID);

    expect(s.readSync(CONVERSATION_ID)).toEqual([]);
  });

  it('keeps pending notes when a refresh races their successful flush', async () => {
    const db = database();
    const s = new ScratchpadService(db.prisma as any);
    await s.write(CONVERSATION_ID, 'pending note');

    let releaseRead!: () => void;
    db.pauseRead(new Promise<void>((resolve) => { releaseRead = resolve; }));
    const refresh = s.ensureHydrated(CONVERSATION_ID);
    await vi.waitFor(() => expect(db.prisma.conversation.findUnique).toHaveBeenCalledTimes(2));
    await (s as any).flush(CONVERSATION_ID);
    expect((s as any).pending.has(CONVERSATION_ID)).toBe(false);
    releaseRead();
    await refresh;

    expect(s.readSync(CONVERSATION_ID).map((item) => item.note)).toEqual(['pending note']);
  });

  it('does not include raw persistence errors in logs', async () => {
    vi.useFakeTimers();
    const db = database();
    const s = new ScratchpadService(db.prisma as any);
    const warn = vi.spyOn((s as any).logger, 'warn').mockImplementation(() => undefined);
    const secret = 'SELECT working_memory; private scratchpad note';

    await s.write(CONVERSATION_ID, 'note');
    db.prisma.$transaction.mockRejectedValueOnce(new Error(secret));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(warn).toHaveBeenCalledWith(
      `scratchpad flush failed for conversation ${CONVERSATION_ID}`,
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
  });

  it('evicts hydration state during GC so the next read reloads the database', async () => {
    const db = database([entry('old')]);
    const s = new ScratchpadService(db.prisma as any);
    expect((await s.read(CONVERSATION_ID))[0].note).toBe('old');

    const state = s as any;
    state.lastAccess.set(CONVERSATION_ID, 0);
    for (let index = 0; index < 99; index++) {
      const id = `cached-${index}`;
      state.store.set(id, [entry(id)]);
      state.lastAccess.set(id, 0);
      state.hydrated.add(id);
    }
    state.gc();
    db.memory = [entry('fresh')];

    expect((await s.read(CONVERSATION_ID))[0].note).toBe('fresh');
    expect(db.prisma.conversation.findUnique).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer note pending when an older flush is already in flight', async () => {
    const db = database();
    const s = new ScratchpadService(db.prisma as any);
    await s.write(CONVERSATION_ID, 'first');

    let release!: () => void;
    db.pauseNext(new Promise<void>((resolve) => { release = resolve; }));
    const firstFlush = (s as any).flush(CONVERSATION_ID);
    await Promise.resolve();
    await s.write(CONVERSATION_ID, 'second');
    release();
    await firstFlush;

    expect((s as any).pending.get(CONVERSATION_ID).map((item: any) => item.note)).toEqual(['second']);
    await (s as any).flush(CONVERSATION_ID);
    expect(db.memory.map((item: any) => item.note)).toEqual(['first', 'second']);
    expect(s.readSync(CONVERSATION_ID).map((item) => item.note)).toEqual(['first', 'second']);
  });

  it('ignores an already-queued stale debounce callback without deleting the newer timer', async () => {
    const callbacks: Array<() => void> = [];
    const handles: NodeJS.Timeout[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void) => {
      callbacks.push(callback);
      const handle = { index: handles.length } as unknown as NodeJS.Timeout;
      handles.push(handle);
      return handle;
    }) as any);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => undefined);
    const db = database();
    const s = new ScratchpadService(db.prisma as any);

    await s.write(CONVERSATION_ID, 'first');
    await s.write(CONVERSATION_ID, 'second');
    expect((s as any).flushTimers.get(CONVERSATION_ID)).toBe(handles[1]);

    callbacks[0]();
    expect((s as any).flushTimers.get(CONVERSATION_ID)).toBe(handles[1]);
    expect(db.prisma.$transaction).not.toHaveBeenCalled();

    callbacks[1]();
    await vi.waitFor(() => expect(db.prisma.$transaction).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect((s as any).flushTimers.has(CONVERSATION_ID)).toBe(false));
  });

  it('merges concurrent replica flushes from the locked database value', async () => {
    const db = database([entry('existing', 'existing')]);
    const first = new ScratchpadService(db.prisma as any);
    const second = new ScratchpadService(db.prisma as any);
    await Promise.all([
      first.write(CONVERSATION_ID, 'from first replica'),
      second.write(CONVERSATION_ID, 'from second replica'),
    ]);

    await Promise.all([
      (first as any).flush(CONVERSATION_ID),
      (second as any).flush(CONVERSATION_ID),
    ]);

    expect(db.memory.map((item: any) => item.note)).toEqual([
      'existing',
      'from first replica',
      'from second replica',
    ]);
    expect(db.tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(db.tx.conversation.update).toHaveBeenCalledTimes(2);
  });
});
