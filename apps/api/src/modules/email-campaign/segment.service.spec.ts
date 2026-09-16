import { describe, it, expect } from 'vitest';
import { SegmentService } from './segment.service';

// SegmentService.buildWhere 是纯函数（不碰 DB），直接测
const svc = new SegmentService(null as any);

describe('SegmentService.buildWhere', () => {
  it('基础 where 含 subscribed + 非 bounced', () => {
    const { where } = svc.buildWhere('tenant-1', {});
    expect(where.tenantId).toBe('tenant-1');
    expect(where.subscribed).toBe(true);
    expect(where.bounced).toBe(false);
  });

  it('tags includes → has', () => {
    const { where } = svc.buildWhere('t', { all: [{ field: 'tags', op: 'includes', value: 'amazon_buyer' }] });
    expect(where.AND).toContainEqual({ tags: { has: 'amazon_buyer' } });
  });

  it('tags excludes → NOT has', () => {
    const { where } = svc.buildWhere('t', { all: [{ field: 'tags', op: 'excludes', value: 'vip' }] });
    expect(where.AND).toContainEqual({ NOT: { tags: { has: 'vip' } } });
  });

  it('顶层列 eq / contains / exists', () => {
    const eq = svc.buildWhere('t', { all: [{ field: 'source', op: 'eq', value: 'import' }] });
    expect(eq.where.AND).toContainEqual({ source: 'import' });
    const contains = svc.buildWhere('t', { all: [{ field: 'email', op: 'contains', value: 'gmail' }] });
    expect(contains.where.AND).toContainEqual({ email: { contains: 'gmail', mode: 'insensitive' } });
  });

  it('any → OR 子句', () => {
    const { where } = svc.buildWhere('t', { any: [{ field: 'source', op: 'eq', value: 'a' }, { field: 'source', op: 'eq', value: 'b' }] });
    expect(where.OR).toHaveLength(2);
  });

  it('attributes 条件走 postFilter', () => {
    const { postFilter } = svc.buildWhere('t', { all: [{ field: 'attributes.country', op: 'eq', value: 'US' }] });
    expect(postFilter).not.toBeNull();
    expect(postFilter!({ attributes: { country: 'US' } })).toBe(true);
    expect(postFilter!({ attributes: { country: 'CN' } })).toBe(false);
  });

  it('attributes 数值比较 gt/lt/gte/lte', () => {
    const gt = svc.buildWhere('t', { all: [{ field: 'attributes.ltv', op: 'gt', value: 100 }] }).postFilter!;
    expect(gt({ attributes: { ltv: 150 } })).toBe(true);
    expect(gt({ attributes: { ltv: 50 } })).toBe(false);

    const lte = svc.buildWhere('t', { all: [{ field: 'attributes.ltv', op: 'lte', value: 100 }] }).postFilter!;
    expect(lte({ attributes: { ltv: 100 } })).toBe(true);
    expect(lte({ attributes: { ltv: 101 } })).toBe(false);
  });

  it('attributes exists', () => {
    const ex = svc.buildWhere('t', { all: [{ field: 'attributes.phone', op: 'exists', value: null }] }).postFilter!;
    expect(ex({ attributes: { phone: '123' } })).toBe(true);
    expect(ex({ attributes: {} })).toBe(false);
  });

  it('多 attributes 条件全部满足才通过 (AND)', () => {
    const { postFilter } = svc.buildWhere('t', {
      all: [
        { field: 'attributes.country', op: 'eq', value: 'US' },
        { field: 'attributes.ltv', op: 'gt', value: 100 },
      ],
    });
    expect(postFilter!({ attributes: { country: 'US', ltv: 200 } })).toBe(true);
    expect(postFilter!({ attributes: { country: 'US', ltv: 50 } })).toBe(false);
    expect(postFilter!({ attributes: { country: 'CN', ltv: 200 } })).toBe(false);
  });

  it('无 attributes 条件时 postFilter 为 null', () => {
    const { postFilter } = svc.buildWhere('t', { all: [{ field: 'source', op: 'eq', value: 'x' }] });
    expect(postFilter).toBeNull();
  });
});
