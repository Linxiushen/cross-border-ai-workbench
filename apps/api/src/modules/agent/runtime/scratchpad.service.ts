import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../common/prisma.service';

interface ScratchpadEntry {
  /** Stable id makes a retried append idempotent after an ambiguous DB result. */
  id?: string;
  ts: number;
  note: string;
  tags?: string[];
}

const MAX_ENTRIES_PER_CONV = 50;
const MAX_NOTE_LENGTH = 500;
const TTL_MS = 4 * 60 * 60_000; // 4h —— 远超平均对话长度，但避免内存无限增长
const DEBOUNCE_MS = 5_000;       // 写后 5s 没新变动则 flush 到 DB

/**
 * Scratchpad —— per-conversation 临时记事本（区别于 user_memory 跨对话长期记忆）。
 *
 * 设计:
 *   - 仅在当前对话内可见，对话结束自然丢弃
 *   - 内存热缓存 + conversation.workingMemory 持久化；不是跨对话长期记忆
 *   - Runtime 每个 turn 把 scratchpad 内容 injec 进 system prompt
 *   - Claude 可以通过 scratchpad_write 工具主动写笔记（"试过 X，失败了，下次别试"）
 *
 * 解决的真实问题:
 *   - agent 在同一 turn 内重复调用失败工具（"keyword_mining 报错了，让我再试一遍同样的参数..."）
 *   - 复杂任务半途 agent "忘了"前面试过哪些方向，绕回去
 *   - 用户多轮对话里，agent 失忆比较明显
 *
 * 不替代 user_memory：那个存"品牌名/市场偏好"等永久信息；scratchpad 存"本对话临时草稿"。
 */
@Injectable()
export class ScratchpadService implements OnModuleDestroy {
  private readonly logger = new Logger(ScratchpadService.name);
  private store = new Map<string, ScratchpadEntry[]>();
  private lastAccess = new Map<string, number>();
  // Pending entries are appended to a freshly locked DB snapshot. Never flush
  // the whole in-memory cache: another API replica may have added entries.
  private pending = new Map<string, ScratchpadEntry[]>();
  private flushTimers = new Map<string, NodeJS.Timeout>();
  private hydrated = new Set<string>(); // 已经从 DB 拉过的 conversationId
  private hydrationInFlight = new Map<string, Promise<void>>();
  private persistenceInFlight = new Map<string, Promise<unknown>>();
  private generations = new Map<string, number>();
  private destroying = false;

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async onModuleDestroy() {
    this.destroying = true;
    for (const timer of this.flushTimers.values()) clearTimeout(timer);
    this.flushTimers.clear();
    // Queue one last pass behind any write already holding this conversation's
    // persistence lane. A failed earlier pass does not poison the retry.
    const conversationIds = new Set([...this.pending.keys(), ...this.persistenceInFlight.keys()]);
    await Promise.allSettled([...conversationIds].map((conversationId) => this.flush(conversationId)));
  }

  /**
   * 首次访问一个对话 → 从 DB 拉它的 workingMemory 字段填进内存。
   * Tool 内部读写走缓存；每个 turn 的入口可以强制刷新。失败 fail-open。
   */
  private async hydrate(conversationId: string, refresh = false): Promise<void> {
    if (!this.prisma) {
      this.hydrated.add(conversationId);
      return;
    }
    const existing = this.hydrationInFlight.get(conversationId);
    if (existing) return existing;
    if (!refresh && this.hydrated.has(conversationId)) return;

    const generation = this.generation(conversationId);
    // Snapshot before starting the read. A concurrent flush may commit and
    // clear pending while this query still returns the pre-flush DB value.
    const pendingAtRead = [...(this.pending.get(conversationId) ?? [])];
    const hydration = Promise.resolve().then(async () => {
      try {
        const row = await this.prisma!.conversation.findUnique({
          where: { id: conversationId },
          select: { workingMemory: true },
        });
        // clear()/GC may have invalidated this read while it was in flight.
        if (this.generation(conversationId) !== generation) return;
        const fromDb = this.saneEntries(row?.workingMemory);
        // Never merge the whole cache here: it can contain a stale DB snapshot
        // (including legacy entries without ids) that another replica cleared.
        const merged = this.mergeEntries(fromDb, pendingAtRead);
        if (merged.length) this.store.set(conversationId, merged);
        else this.store.delete(conversationId);
        // Mark hydrated only after a successful DB read. A transient failure is
        // fail-open for this call but the next read/write will retry.
        this.hydrated.add(conversationId);
        this.lastAccess.set(conversationId, Date.now());
      } catch {
        this.logger.warn(`scratchpad hydrate failed for conversation ${conversationId}`);
      }
    });
    this.hydrationInFlight.set(conversationId, hydration);
    try {
      await hydration;
    } finally {
      if (this.hydrationInFlight.get(conversationId) === hydration) {
        this.hydrationInFlight.delete(conversationId);
      }
    }
  }

  /** Claude 写笔记 */
  async write(conversationId: string, note: string, tags?: string[]): Promise<{ entries: number }> {
    if (!conversationId) return { entries: 0 };
    await this.hydrate(conversationId);
    const list = this.store.get(conversationId) ?? [];
    const entry: ScratchpadEntry = {
      id: randomUUID(),
      ts: Date.now(),
      note: note.slice(0, MAX_NOTE_LENGTH),
      tags: tags?.slice(0, 5),
    };
    list.push(entry);
    // FIFO 限制条数 —— 防 agent 一直 scratchpad 写到爆
    while (list.length > MAX_ENTRIES_PER_CONV) list.shift();
    this.store.set(conversationId, list);
    if (this.prisma) {
      const pending = this.pending.get(conversationId) ?? [];
      pending.push(entry);
      this.pending.set(conversationId, pending);
    }
    this.lastAccess.set(conversationId, Date.now());
    this.scheduleFlush(conversationId);
    this.gc();
    return { entries: list.length };
  }

  /** Claude 读笔记（runtime 在每 turn 自动 inject 系统 prompt，但 read 工具也可供查询） */
  async read(conversationId: string, tag?: string): Promise<ScratchpadEntry[]> {
    await this.hydrate(conversationId);
    this.lastAccess.set(conversationId, Date.now());
    const list = this.store.get(conversationId) ?? [];
    if (!tag) return list;
    return list.filter((e) => e.tags?.includes(tag));
  }

  /** 同步版本 —— 主循环 inject system prompt 时用（不能 await 太久） */
  readSync(conversationId: string): ScratchpadEntry[] {
    this.lastAccess.set(conversationId, Date.now());
    return this.store.get(conversationId) ?? [];
  }

  /** Debounce: 5s 内多次 write 只 flush 一次 */
  private scheduleFlush(conversationId: string) {
    if (!this.prisma || this.destroying) return;
    const existing = this.flushTimers.get(conversationId);
    if (existing) clearTimeout(existing);
    let timer!: NodeJS.Timeout;
    timer = setTimeout(() => {
      // clearTimeout cannot retract a callback that is already queued. Only the
      // current timer may consume the map entry or start a flush.
      if (this.flushTimers.get(conversationId) !== timer) return;
      this.flushTimers.delete(conversationId);
      void this.flush(conversationId).catch(() => {
        this.logger.warn(`scratchpad flush failed for conversation ${conversationId}`);
        if ((this.pending.get(conversationId)?.length ?? 0) > 0 && !this.flushTimers.has(conversationId)) {
          this.scheduleFlush(conversationId);
        }
      });
    }, DEBOUNCE_MS);
    this.flushTimers.set(conversationId, timer);
  }

  private async flush(conversationId: string): Promise<void> {
    if (!this.prisma) return;
    return this.enqueuePersistence(conversationId, async () => {
      const batch = [...(this.pending.get(conversationId) ?? [])];
      if (!batch.length) return;
      const exists = await this.appendLocked(conversationId, batch);
      const flushedIds = new Set(batch.map((entry) => entry.id));
      const remaining = (this.pending.get(conversationId) ?? []).filter(
        (entry) => !flushedIds.has(entry.id),
      );
      if (remaining.length) this.pending.set(conversationId, remaining);
      else this.pending.delete(conversationId);
      if (!exists) this.logger.debug(`flush noop for ${conversationId}: conversation no longer exists`);
    });
  }

  /** Serialize local flush/clear operations, while the DB row lock serializes replicas. */
  private enqueuePersistence<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.persistenceInFlight.get(conversationId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.persistenceInFlight.set(conversationId, current);
    current.then(
      () => { if (this.persistenceInFlight.get(conversationId) === current) this.persistenceInFlight.delete(conversationId); },
      () => { if (this.persistenceInFlight.get(conversationId) === current) this.persistenceInFlight.delete(conversationId); },
    );
    return current;
  }

  /**
   * PostgreSQL row locking gives us a fresh workingMemory value and makes the
   * read/merge/update atomic across API replicas. Entry ids also make a retry
   * safe when the client cannot tell whether an earlier transaction committed.
   */
  private async appendLocked(conversationId: string, entries: ScratchpadEntry[]): Promise<boolean> {
    return this.prisma!.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ workingMemory: unknown }>>`
        SELECT working_memory AS "workingMemory"
        FROM conversations
        WHERE id = ${conversationId}::uuid
        FOR UPDATE
      `;
      if (!rows.length) return false;
      const merged = this.mergeEntries(this.saneEntries(rows[0].workingMemory), entries);
      await tx.conversation.update({
        where: { id: conversationId },
        data: { workingMemory: merged as any },
      });
      return true;
    });
  }

  private async clearLocked(conversationId: string): Promise<boolean> {
    return this.prisma!.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE
      `;
      if (!rows.length) return false;
      await tx.conversation.update({
        where: { id: conversationId },
        data: { workingMemory: [] as any },
      });
      return true;
    });
  }

  private saneEntries(value: unknown): ScratchpadEntry[] {
    if (!Array.isArray(value)) return [];
    const sane: ScratchpadEntry[] = [];
    for (const candidate of value) {
      if (!candidate || typeof candidate !== 'object') continue;
      const entry = candidate as Record<string, unknown>;
      if (typeof entry.note !== 'string' || typeof entry.ts !== 'number' || !Number.isFinite(entry.ts)) continue;
      const tags = Array.isArray(entry.tags)
        ? entry.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 5)
        : undefined;
      sane.push({
        ...(typeof entry.id === 'string' && entry.id ? { id: entry.id } : {}),
        ts: entry.ts,
        note: entry.note.slice(0, MAX_NOTE_LENGTH),
        ...(tags ? { tags } : {}),
      });
    }
    return sane.slice(-MAX_ENTRIES_PER_CONV);
  }

  private mergeEntries(base: ScratchpadEntry[], additions: ScratchpadEntry[]): ScratchpadEntry[] {
    const merged = [...base];
    const ids = new Set(base.flatMap((entry) => entry.id ? [entry.id] : []));
    for (const entry of additions) {
      if (entry.id && ids.has(entry.id)) continue;
      merged.push(entry);
      if (entry.id) ids.add(entry.id);
    }
    return merged.slice(-MAX_ENTRIES_PER_CONV);
  }

  private generation(conversationId: string): number {
    return this.generations.get(conversationId) ?? 0;
  }

  private invalidate(conversationId: string) {
    this.generations.set(conversationId, this.generation(conversationId) + 1);
    this.hydrated.delete(conversationId);
  }

  /** 渲染成 system prompt 注入片段。空内容返回空字符串。同步 —— 必要时调用者先 hydrate。 */
  renderForSystemPrompt(conversationId: string): string {
    const list = this.readSync(conversationId);
    if (list.length === 0) return '';
    const recent = list.slice(-20); // 只 inject 最近 20 条，更早的本对话已 forgot
    const lines = recent.map((e) => {
      const tagStr = e.tags?.length ? ` [${e.tags.join(',')}]` : '';
      return `  - ${e.note}${tagStr}`;
    });
    return (
      '\n\n[Working memory — your own notes in this conversation, persist across turns within the convo]\n' +
      lines.join('\n')
    );
  }

  /** 主循环开始前调一次，确保 system prompt 渲染时是最新的 */
  async ensureHydrated(conversationId: string): Promise<void> {
    return this.hydrate(conversationId, true);
  }

  async clear(conversationId: string): Promise<{ cleared: number }> {
    const list = this.store.get(conversationId);
    const n = list?.length ?? 0;
    this.store.delete(conversationId);
    this.lastAccess.delete(conversationId);
    this.pending.delete(conversationId);
    this.invalidate(conversationId);
    // The local view is intentionally empty while the serialized DB clear is
    // pending; a concurrent new write appends after that clear.
    this.hydrated.add(conversationId);
    this.lastAccess.set(conversationId, Date.now());
    const timer = this.flushTimers.get(conversationId);
    if (timer) { clearTimeout(timer); this.flushTimers.delete(conversationId); }
    if (this.prisma) {
      await this.enqueuePersistence(conversationId, () => this.clearLocked(conversationId)).catch(() => {
        this.hydrated.delete(conversationId);
        this.logger.debug(`scratchpad clear failed for conversation ${conversationId}`);
      });
    }
    return { cleared: n };
  }

  /** 简单 GC: 4h 未访问的对话扔掉，防止内存泄漏 */
  private gc() {
    if (this.lastAccess.size < 100) return; // 阈值前不做
    const cutoff = Date.now() - TTL_MS;
    for (const [k, t] of this.lastAccess) {
      if (
        t < cutoff &&
        !this.pending.has(k) &&
        !this.flushTimers.has(k) &&
        !this.persistenceInFlight.has(k) &&
        !this.hydrationInFlight.has(k)
      ) {
        this.store.delete(k);
        this.lastAccess.delete(k);
        this.hydrated.delete(k);
        this.generations.delete(k);
      }
    }
  }

  /** ops 健康指标 */
  stats() {
    return {
      activeConversations: this.store.size,
      totalEntries: Array.from(this.store.values()).reduce((s, l) => s + l.length, 0),
    };
  }
}
