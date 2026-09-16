import { describe, it, expect } from 'vitest';
import { normalizeQuery, exactKey, buildNamespace } from './cache-key.util';

describe('normalizeQuery', () => {
  it('折叠空白 + trim', () => {
    expect(normalizeQuery('  hello   world  ')).toBe('hello world');
  });
  it('默认 lowercase', () => {
    expect(normalizeQuery('Hello WORLD')).toBe('hello world');
  });
  it('可关 lowercase', () => {
    expect(normalizeQuery('Hello', { lowercase: false })).toBe('Hello');
  });
  it('去尾随标点（中英）', () => {
    expect(normalizeQuery('翻译这句。')).toBe('翻译这句');
    expect(normalizeQuery('translate this!!!')).toBe('translate this');
  });
  it('折叠重复标点', () => {
    expect(normalizeQuery('really???', { stripTrailingPunct: false })).toBe('really?');
  });
  it('NFKC 归一（全角→半角）', () => {
    expect(normalizeQuery('ＡＢＣ')).toBe('abc');
  });
  it('空输入安全', () => {
    expect(normalizeQuery('')).toBe('');
    expect(normalizeQuery(undefined as any)).toBe('');
  });
});

describe('exactKey', () => {
  it('同义 query 归一化后 → 同 key', () => {
    const a = exactKey('ns', '  Hello World!  ');
    const b = exactKey('ns', 'hello world');
    expect(a).toBe(b);
  });
  it('不同 namespace → 不同 key（隔离）', () => {
    expect(exactKey('ns1', 'q')).not.toBe(exactKey('ns2', 'q'));
  });
  it('返回 64 位 hex（sha256）', () => {
    expect(exactKey('ns', 'q')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('buildNamespace', () => {
  it('拼接全部维度', () => {
    expect(buildNamespace({ tenantId: 't1', purpose: 'listing', model: 'haiku', temperature: 0.7 })).toBe(
      't1:listing:haiku:t0.7',
    );
  });
  it('缺省维度有 fallback', () => {
    expect(buildNamespace({ purpose: 'chat' })).toBe('global:chat:any:tdef');
  });
  it('不同模型 → 不同 namespace（不共享缓存）', () => {
    const a = buildNamespace({ purpose: 'x', model: 'haiku' });
    const b = buildNamespace({ purpose: 'x', model: 'opus' });
    expect(a).not.toBe(b);
  });
});
