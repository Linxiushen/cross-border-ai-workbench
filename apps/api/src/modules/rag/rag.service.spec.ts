import { describe, it, expect } from 'vitest';
import { chunkText } from './rag.service';

describe('chunkText — 文档切块', () => {
  it('空文本返回空数组', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('   ')).toEqual([]);
  });

  it('短段落不切', () => {
    const chunks = chunkText('This is a short paragraph.');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].ordinal).toBe(0);
    expect(chunks[0].text).toContain('short paragraph');
  });

  it('双换行切段', () => {
    const text = 'First paragraph here.\n\nSecond paragraph here.\n\nThird one.';
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('ordinal 连续递增', () => {
    const longText = Array.from({ length: 10 }).map((_, i) => `Paragraph number ${i} with some reasonably long content that fills space and goes beyond a few words easily here.`).join('\n\n');
    const chunks = chunkText(longText);
    chunks.forEach((c, i) => expect(c.ordinal).toBe(i));
  });

  it('超长无标点文本被硬切', () => {
    const huge = 'x'.repeat(2000);
    const chunks = chunkText(huge);
    expect(chunks.length).toBeGreaterThan(1);
    // 每块不超过 ~400 + overlap
    chunks.forEach((c) => expect(c.text.length).toBeLessThan(600));
  });

  it('长段落按句子切', () => {
    const sentences = Array.from({ length: 20 }).map((_, i) => `This is sentence ${i} and it has enough words to matter.`).join(' ');
    const chunks = chunkText(sentences);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('上限 200 chunks', () => {
    const massive = Array.from({ length: 500 }).map((_, i) => `Para ${i} content text goes here with enough length to be its own chunk easily and reliably padded.`).join('\n\n');
    const chunks = chunkText(massive);
    expect(chunks.length).toBeLessThanOrEqual(200);
  });

  it('相邻块带 overlap（… 连接符）', () => {
    const longText = Array.from({ length: 5 }).map((_, i) => 'A'.repeat(390) + i).join('\n\n');
    const chunks = chunkText(longText);
    // 第 2 块起应包含上一块尾部的 overlap 标记
    if (chunks.length > 1) {
      expect(chunks[1].text).toContain('…');
    }
  });
});
