import { describe, it, expect } from 'vitest';
import { LruTtlStore } from './lru-ttl.store';

/** 可控时钟 */
function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('LruTtlStore — 基础', () => {
  it('set/get', () => {
    const s = new LruTtlStore<number>(10, 1000);
    s.set('a', 1);
    expect(s.get('a')).toBe(1);
    expect(s.get('missing')).toBeUndefined();
  });
  it('delete / clear', () => {
    const s = new LruTtlStore<number>(10, 1000);
    s.set('a', 1);
    expect(s.delete('a')).toBe(true);
    expect(s.get('a')).toBeUndefined();
    s.set('b', 2);
    s.clear();
    expect(s.get('b')).toBeUndefined();
  });
  it('has 反映过期', () => {
    const clk = fakeClock();
    const s = new LruTtlStore<number>(10, 1000, clk.now);
    s.set('a', 1);
    expect(s.has('a')).toBe(true);
    clk.advance(1001);
    expect(s.has('a')).toBe(false);
  });
});

describe('LruTtlStore — TTL', () => {
  it('过期后 get 返回 undefined + 惰性删除', () => {
    const clk = fakeClock();
    const s = new LruTtlStore<number>(10, 1000, clk.now);
    s.set('a', 1);
    clk.advance(999);
    expect(s.get('a')).toBe(1);
    clk.advance(2);
    expect(s.get('a')).toBeUndefined();
    expect(s.stats().expirations).toBe(1);
  });
  it('per-entry ttl 覆盖默认', () => {
    const clk = fakeClock();
    const s = new LruTtlStore<number>(10, 1000, clk.now);
    s.set('short', 1, 100);
    s.set('long', 2, 5000);
    clk.advance(200);
    expect(s.get('short')).toBeUndefined();
    expect(s.get('long')).toBe(2);
  });
  it('prune 批量清过期', () => {
    const clk = fakeClock();
    const s = new LruTtlStore<number>(10, 1000, clk.now);
    s.set('a', 1);
    s.set('b', 2);
    clk.advance(1001);
    s.set('c', 3);
    expect(s.prune()).toBe(2);
    expect(s.get('c')).toBe(3);
  });
  it('entries() 只返回未过期', () => {
    const clk = fakeClock();
    const s = new LruTtlStore<number>(10, 1000, clk.now);
    s.set('a', 1, 100);
    s.set('b', 2, 5000);
    clk.advance(200);
    const ks = s.entries().map((e) => e.key);
    expect(ks).toEqual(['b']);
  });
});

describe('LruTtlStore — LRU 淘汰', () => {
  it('超容量淘汰最久未访问', () => {
    const s = new LruTtlStore<number>(2, 10000);
    s.set('a', 1);
    s.set('b', 2);
    s.set('c', 3); // 超容量 → 淘汰 a
    expect(s.get('a')).toBeUndefined();
    expect(s.get('b')).toBe(2);
    expect(s.get('c')).toBe(3);
    expect(s.stats().evictions).toBe(1);
  });
  it('get 刷新 LRU 顺序（被访问的不被淘汰）', () => {
    const s = new LruTtlStore<number>(2, 10000);
    s.set('a', 1);
    s.set('b', 2);
    s.get('a'); // a 变最新
    s.set('c', 3); // 淘汰最旧的 b
    expect(s.get('a')).toBe(1);
    expect(s.get('b')).toBeUndefined();
  });
  it('重复 set 同 key 不增长 size', () => {
    const s = new LruTtlStore<number>(5, 10000);
    s.set('a', 1);
    s.set('a', 2);
    expect(s.stats().size).toBe(1);
    expect(s.get('a')).toBe(2);
  });
  it('记录 hits', () => {
    const s = new LruTtlStore<number>(5, 10000);
    s.set('a', 1);
    s.get('a');
    s.get('a');
    const e = s.entries().find((x) => x.key === 'a')!;
    expect(e.entry.hits).toBe(2);
  });
});
