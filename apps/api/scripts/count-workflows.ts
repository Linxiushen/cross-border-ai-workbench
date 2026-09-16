import { PrismaClient } from '@prisma/client';
const p = new PrismaClient();
(async () => {
  const c = await p.workflow.count();
  const tplCloned = await p.workflow.findMany({
    select: { id: true, name: true, status: true, tenantId: true },
    take: 20,
    orderBy: { createdAt: 'desc' },
  });
  console.log(JSON.stringify({ count: c, sample: tplCloned }, null, 2));
  await p.$disconnect();
})();
