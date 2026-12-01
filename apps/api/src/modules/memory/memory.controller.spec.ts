import { describe, expect, it, vi } from 'vitest';
import { MemoryController } from './memory.controller';

const user = { tenantId: 'tenant-a', userId: 'user-a', email: 'a@example.test' };
const create = () => {
  let records = [
    { id: 'own-brand', tenantId: 'tenant-a', userId: 'user-a', category: 'brand', value: 'OWN BRAND' },
    { id: 'own-market', tenantId: 'tenant-a', userId: 'user-a', category: 'market', value: 'OWN MARKET' },
    { id: 'colleague-brand', tenantId: 'tenant-a', userId: 'user-b', category: 'brand', value: 'COLLEAGUE PRIVATE' },
    { id: 'other-brand', tenantId: 'tenant-b', userId: 'user-a', category: 'brand', value: 'OTHER TENANT PRIVATE' },
  ];
  const matches = (row: (typeof records)[number], where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => row[key as keyof typeof row] === value);
  const prisma = { userMemory: {
    findMany: vi.fn(async ({ where }: any) => records.filter((row) => matches(row, where))),
    deleteMany: vi.fn(async ({ where }: any) => {
      const before = records.length;
      records = records.filter((row) => !matches(row, where));
      return { count: before - records.length };
    }),
  } };
  return { controller: new MemoryController(prisma as any, {} as any), records: () => records, prisma };
};

describe('MemoryController private ownership', () => {
  it.each([
    { category: undefined, expected: ['OWN BRAND', 'OWN MARKET'] },
    { category: 'brand', expected: ['OWN BRAND'] },
  ])('lists only the caller\'s memories with category=$category', async ({ category, expected }) => {
    const { controller } = create();
    expect((await controller.list(user, category)).map((row: any) => row.value)).toEqual(expected);
  });

  it.each(['colleague-brand', 'other-brand'])('cannot delete a memory owned by someone else: %s', async (id) => {
    const { controller, records } = create();
    await controller.remove(user, id);
    expect(records().map((row) => row.id)).toContain(id);
  });

  it('deletes the caller\'s own memory', async () => {
    const { controller, records, prisma } = create();
    expect(await controller.remove(user, 'own-brand')).toEqual({ deleted: true });
    expect(records().map((row) => row.id)).not.toContain('own-brand');
    expect(prisma.userMemory.deleteMany).toHaveBeenCalledWith({ where: { id: 'own-brand', tenantId: user.tenantId, userId: user.userId } });
  });
});
