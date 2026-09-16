/**
 * LruTtlStore —— 带 TTL 的 LRU 缓存（纯内存，泛型，0 依赖）
 *
 * 语义缓存的内存层用它存 { 归一化键 → entry }。两个淘汰维度:
 *   - TTL：entry 过期（按写入时间 + ttlMs）→ get 时惰性删除
 *   - 容量：超过 maxEntries → 淘汰最久未访问的（LRU）
 *
 * 用 Map 的插入顺序天然维护 LRU：每次 get/set 命中就 delete+set 把它移到尾部，
 * 淘汰时取 keys().next()（最旧的）。O(1) 均摊。
 */

export interface LruEntry<V> {
  value: V;
  expiresAt: number; // epoch ms；Infinity = 永不过期
  createdAt: number;
  hits: number;
}

export interface LruStats {
  size: number;
  maxEntries: number;
  evictions: number;
  expirations: number;
}

export class LruTtlStore<V> {
  private map = new Map<string, LruEntry<V>>();
  private evictions = 0;
  private expirations = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly defaultTtlMs: number,
    /** 注入时钟，便于单测控制时间 */
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expiresAt <= this.now()) {
      this.map.delete(key);
      this.expirations++;
      return undefined;
    }
    // LRU touch：移到尾部
    this.map.delete(key);
    e.hits++;
    this.map.set(key, e);
    return e.value;
  }

  set(key: string, value: V, ttlMs?: number): void {
    const ttl = ttlMs ?? this.defaultTtlMs;
    const now = this.now();
    // 已存在则先删（保证移到尾部 + 不重复计数）
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: ttl === Infinity ? Infinity : now + ttl,
      createdAt: now,
      hits: 0,
    });
    this.evictIfNeeded();
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  /** 返回未过期的全部 entry（语义检索需要遍历候选时用） */
  entries(): Array<{ key: string; entry: LruEntry<V> }> {
    const out: Array<{ key: string; entry: LruEntry<V> }> = [];
    const now = this.now();
    for (const [key, entry] of this.map) {
      if (entry.expiresAt > now) out.push({ key, entry });
    }
    return out;
  }

  /** 主动清理过期项（可被 cron 周期调用，避免冷 entry 长期占内存） */
  prune(): number {
    const now = this.now();
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (entry.expiresAt <= now) {
        this.map.delete(key);
        removed++;
      }
    }
    this.expirations += removed;
    return removed;
  }

  stats(): LruStats {
    return {
      size: this.map.size,
      maxEntries: this.maxEntries,
      evictions: this.evictions,
      expirations: this.expirations,
    };
  }

  private evictIfNeeded(): void {
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
      this.evictions++;
    }
  }
}
