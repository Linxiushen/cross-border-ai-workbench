import { describe, it, expect } from 'vitest';
import { ScratchpadService } from './scratchpad.service';

// 无 prisma 注入 → 纯内存模式（hydrate noop）
function svc() { return new ScratchpadService(undefined as any); }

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
});
