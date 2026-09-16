import { describe, it, expect } from 'vitest';
import { FewShotSelectorService, FewShotExample } from './few-shot-selector.service';
import { EmbeddingService, MockEmbeddingProvider } from '../embedding/embedding.service';
import { TemplateEngineService } from './template-engine.service';

function makeSelector() {
  const emb = new EmbeddingService(new MockEmbeddingProvider());
  return new FewShotSelectorService(emb, new TemplateEngineService());
}

const POOL: FewShotExample[] = [
  { id: '1', input: 'wireless earbuds bluetooth headphones', output: 'out-earbuds', tags: ['audio'] },
  { id: '2', input: 'yoga mat exercise fitness', output: 'out-yoga', tags: ['fitness'] },
  { id: '3', input: 'bluetooth wireless speaker audio', output: 'out-speaker', tags: ['audio'] },
  { id: '4', input: 'running shoes sneakers sport', output: 'out-shoes', tags: ['fitness'] },
];

describe('FewShotSelector — kNN 相关性', () => {
  it('选出与 query 语义最近的例子', async () => {
    const sel = makeSelector();
    const r = await sel.select('bluetooth earbuds', POOL, { k: 2 });
    expect(r.length).toBe(2);
    // 音频类（earbuds/speaker）应排在前
    expect(r.map((x) => x.id)).toContain('1');
  });

  it('similarity 单调递减排序的首个最高', async () => {
    const sel = makeSelector();
    const r = await sel.select('wireless earbuds bluetooth', POOL, { k: 4, lambda: 1 });
    // lambda=1 纯相关性，第一个应是完全匹配的 id=1
    expect(r[0].id).toBe('1');
    expect(r[0].similarity).toBeGreaterThan(0);
  });

  it('k 限制返回数量', async () => {
    const sel = makeSelector();
    const r = await sel.select('audio', POOL, { k: 1 });
    expect(r.length).toBe(1);
  });
});

describe('FewShotSelector — tag 过滤', () => {
  it('只在指定 tag 内选', async () => {
    const sel = makeSelector();
    const r = await sel.select('anything', POOL, { k: 5, filterTags: ['fitness'] });
    expect(r.every((x) => (x.tags ?? []).includes('fitness'))).toBe(true);
    expect(r.length).toBe(2);
  });

  it('tag 无匹配 → 空', async () => {
    const sel = makeSelector();
    const r = await sel.select('x', POOL, { filterTags: ['nonexistent'] });
    expect(r).toEqual([]);
  });
});

describe('FewShotSelector — MMR 多样性', () => {
  it('低 lambda 偏多样：不会两个都选高度相似的 audio', async () => {
    const sel = makeSelector();
    // query 偏 audio，但 lambda 低 → 第二个应跳到不同簇
    const diverse = await sel.select('bluetooth wireless', POOL, { k: 2, lambda: 0.1 });
    const ids = diverse.map((x) => x.id);
    // 至少包含一个非 audio 类（多样性生效）
    const hasNonAudio = ids.some((id) => id === '2' || id === '4');
    expect(hasNonAudio || ids.length < 2).toBe(true);
  });

  it('mmrScore 字段存在', async () => {
    const sel = makeSelector();
    const r = await sel.select('audio', POOL, { k: 2 });
    expect(typeof r[0].mmrScore).toBe('number');
  });
});

describe('FewShotSelector — token 预算 / 渲染', () => {
  it('maxTokens 限制选取（至少保留 1 个）', async () => {
    const sel = makeSelector();
    const r = await sel.select('audio', POOL, { k: 4, maxTokens: 1 });
    expect(r.length).toBeGreaterThanOrEqual(1);
  });

  it('minSimilarity 过滤掉低分', async () => {
    const sel = makeSelector();
    const r = await sel.select('wireless earbuds', POOL, { k: 4, minSimilarity: 0.99 });
    // 阈值很高，几乎过滤干净
    expect(r.length).toBeLessThanOrEqual(1);
  });

  it('renderExamples 默认 XML 包裹', () => {
    const sel = makeSelector();
    const out = sel.renderExamples([
      { id: '1', input: 'q', output: 'a', similarity: 1, mmrScore: 1 },
    ]);
    expect(out).toContain('<example');
    expect(out).toContain('<input>q</input>');
    expect(out).toContain('<output>a</output>');
  });

  it('空选取 → 空串', () => {
    expect(makeSelector().renderExamples([])).toBe('');
  });
});

describe('FewShotSelector — embedPool', () => {
  it('为缺 embedding 的例子补算', async () => {
    const sel = makeSelector();
    const pool: FewShotExample[] = [{ id: '1', input: 'hello', output: 'x' }];
    await sel.embedPool(pool);
    expect(Array.isArray(pool[0].embedding)).toBe(true);
    expect(pool[0].embedding!.length).toBeGreaterThan(0);
  });
});
