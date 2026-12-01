import { describe, expect, it, vi } from 'vitest';
import { MeResolver } from './me.resolver';

describe('MeResolver private memories', () => {
  it.each([undefined, 'brand'])('keeps category=%s scoped to the authenticated user', async (category) => {
    const updatedAt = new Date('2026-01-01T00:00:00Z');
    const rows = [
      { id: 'own', tenantId: 'tenant-a', userId: 'user-a', key: 'brand', value: 'OWN', category: 'brand', updatedAt },
      { id: 'colleague', tenantId: 'tenant-a', userId: 'user-b', key: 'brand', value: 'PRIVATE COLLEAGUE', category: 'brand', updatedAt },
      { id: 'other', tenantId: 'tenant-b', userId: 'user-a', key: 'brand', value: 'PRIVATE TENANT', category: 'brand', updatedAt },
    ];
    const prisma = { userMemory: { findMany: vi.fn(async ({ where }: any) => rows.filter((row) =>
      Object.entries(where).every(([key, value]) => row[key as keyof typeof row] === value))) } };
    const resolver = new MeResolver(prisma as any, {} as any, {} as any);
    const result = await resolver.memories({ tenantId: 'tenant-a', userId: 'user-a', email: 'a@example.test' }, category);
    expect(result.map((row) => row.value)).toEqual(['OWN']);
    expect(prisma.userMemory.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-a', userId: 'user-a' }),
    }));
  });
});
