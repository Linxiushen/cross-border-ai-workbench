import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const models = [
  'workflow',
  'workflowVersion',
  'workflowTrigger',
  'workflowRun',
  'workflowStepRun',
  'workflowTemplate',
  'scheduledJob',
  'webhookSubscription',
  'webhookDelivery',
];

(async () => {
  const out: Record<string, number | string> = {};
  for (const m of models) {
    try {
      // @ts-ignore — dynamic model access
      const count = await prisma[m].count();
      out[m] = count;
    } catch (err: any) {
      out[m] = `ERR: ${err?.message ?? String(err)}`;
    }
  }
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(out, null, 2));
  await prisma.$disconnect();
})();
