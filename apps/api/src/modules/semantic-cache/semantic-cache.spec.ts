import { describe, it, expect, vi } from 'vitest';
import { SemanticCacheService } from './semantic-cache.service';
import { EmbeddingService, MockEmbeddingProvider } from '../embedding/embedding.service';

function makeCache() {
  const emb = new EmbeddingService(new MockEmbeddingProvider());
  // router 和 prisma 都是 @Optional → 传 undefined，纯内存模式
  return new SemanticCacheService(emb);
}

const OPTS = { purpose: 'test', model: 'haiku' as const };

describe('SemanticCache — 精确命中', () => {
  it('miss → set → exact hit', async () => {
    const c = makeCache();
    expect((await c.get('hello world', OPTS)).hit).toBe('miss');
    await c.set('hello world', 'RESP', OPTS);
    const r = await c.get('hello world', OPTS);
    expect(r.hit).toBe('exact');
    expect(r.value).toBe('RESP');
    expect(r.similarity).toBe(1);
  });

  it('归一化等价 query → exact hit', async () => {
    const c = makeCache();
    await c.set('Hello World!', 'RESP', OPTS);
    const r = await c.get('  hello   world  ', OPTS);
    expect(r.hit).toBe('exact');
  });

  it('namespace 隔离：不同 purpose 不串味', async () => {
    const c = makeCache();
    await c.set('q', 'A', { purpose: 'p1' });
    expect((await c.get('q', { purpose: 'p2' })).hit).toBe('miss');
  });
});

describe('SemanticCache — 语义命中', () => {
  it('近义 query 命中（共享 token → 高 cosine）', async () => {
    const c = makeCache();
    await c.set('wireless bluetooth earbuds headphones audio', 'RESP', { ...OPTS, threshold: 0.5 });
    const r = await c.get('bluetooth wireless earbuds audio headphones device', { ...OPTS, threshold: 0.5 });
    expect(r.hit).toBe('semantic');
    expect(r.value).toBe('RESP');
    expect(r.similarity).toBeGreaterThanOrEqual(0.5);
  });

  it('阈值过高 → 不命中（避免错误复用）', async () => {
    const c = makeCache();
    await c.set('yoga mat fitness exercise', 'RESP', { ...OPTS, threshold: 0.99 });
    const r = await c.get('wireless earbuds bluetooth', { ...OPTS, threshold: 0.99 });
    expect(r.hit).toBe('miss');
  });
});

describe('SemanticCache — cached() 封装', () => {
  it('首次跑 producer，二次命中不跑', async () => {
    const c = makeCache();
    const producer = vi.fn().mockResolvedValue('PRODUCED');

    const r1 = await c.cached('compute answer', OPTS, producer);
    expect(r1.cached).toBe(false);
    expect(r1.value).toBe('PRODUCED');
    expect(producer).toHaveBeenCalledTimes(1);

    const r2 = await c.cached('compute answer', OPTS, producer);
    expect(r2.cached).toBe(true);
    expect(r2.value).toBe('PRODUCED');
    expect(producer).toHaveBeenCalledTimes(1); // 没再跑
  });
});

describe('SemanticCache — 统计 / 失效', () => {
  it('stats 反映命中率', async () => {
    const c = makeCache();
    await c.set('q', 'R', OPTS);
    await c.get('q', OPTS); // exact hit
    await c.get('totally different unrelated text', OPTS); // miss
    const s = c.getStats();
    expect(s.exactHits).toBe(1);
    expect(s.misses).toBe(1);
    expect(s.hitRate).toBe(0.5);
  });

  it('invalidateNamespace 清空', async () => {
    const c = makeCache();
    await c.set('q', 'R', OPTS);
    c.invalidateNamespace(OPTS);
    expect((await c.get('q', OPTS)).hit).toBe('miss');
  });

  it('pruneExpired 不报错（无 prisma 模式）', () => {
    const c = makeCache();
    expect(() => c.pruneExpired()).not.toThrow();
  });
});
