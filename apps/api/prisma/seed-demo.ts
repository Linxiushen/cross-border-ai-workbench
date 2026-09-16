/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed orchestrator.
//
// Looks up the demo admin user by email (DEMO_ADMIN_EMAIL || 'admin@neptune.local')
// and runs all five seed streams in sequence: ai-modules, agentic, integrations,
// governance, observability. Each step is wrapped in try/catch with a per-step
// timing log so a failure in one stream doesn't take down the rest.
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient } from '@prisma/client';
import { seedAiModules } from './seed-demo/ai-modules';
import { seedAgentic } from './seed-demo/agentic';
import { seedIntegrations } from './seed-demo/integrations';
import { seedGovernance } from './seed-demo/governance';
import { seedObservability } from './seed-demo/observability';
import { seedWorkflows } from './seed-demo/workflows';
import { seedDeep } from './seed-demo/deep';

interface SeedStep {
  name: string;
  fn: (
    prisma: PrismaClient,
    ctx: { tenantId: string; userId: string },
  ) => Promise<void>;
}

const STEPS: readonly SeedStep[] = [
  { name: 'ai-modules', fn: seedAiModules },
  { name: 'agentic', fn: seedAgentic },
  { name: 'integrations', fn: seedIntegrations },
  { name: 'governance', fn: seedGovernance },
  { name: 'observability', fn: seedObservability },
  { name: 'workflows', fn: seedWorkflows },
  { name: 'deep', fn: seedDeep },
];

interface StepResult {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const overallStart = Date.now();
  const results: StepResult[] = [];

  try {
    const email = process.env.DEMO_ADMIN_EMAIL ?? 'admin@neptune.local';
    console.log(`\n🌱 Demo seed starting — admin lookup: ${email}\n`);

    const admin = await prisma.user.findUnique({
      where: { email },
      select: { id: true, tenantId: true, displayName: true },
    });
    if (!admin) {
      throw new Error(
        `Demo admin user not found (email=${email}). Run the base seed and create the admin user first, or set DEMO_ADMIN_EMAIL.`,
      );
    }

    console.log(
      `👤 Admin found: ${admin.displayName ?? email}\n   tenantId=${admin.tenantId}\n   userId=${admin.id}\n`,
    );

    const ctx = { tenantId: admin.tenantId, userId: admin.id };

    for (const step of STEPS) {
      const stepStart = Date.now();
      console.log(`\n▶️  [${step.name}] starting...`);
      try {
        await step.fn(prisma, ctx);
        const ms = Date.now() - stepStart;
        results.push({ name: step.name, ok: true, ms });
        console.log(`✓ [${step.name}] done in ${ms}ms`);
      } catch (err) {
        const ms = Date.now() - stepStart;
        const msg = (err as Error).message;
        results.push({ name: step.name, ok: false, ms, error: msg });
        console.log(`✕ [${step.name}] FAILED in ${ms}ms — ${msg}`);
      }
    }

    const totalMs = Date.now() - overallStart;
    const okCount = results.filter((r) => r.ok).length;
    console.log('\n────────────────────────────────────────────────');
    console.log('📊 Demo seed summary');
    console.log('────────────────────────────────────────────────');
    for (const r of results) {
      const icon = r.ok ? '✓' : '✕';
      const detail = r.ok ? '' : ` — ${r.error}`;
      console.log(`  ${icon} ${r.name.padEnd(16)} ${String(r.ms).padStart(6)}ms${detail}`);
    }
    console.log('────────────────────────────────────────────────');
    console.log(`Total: ${okCount}/${results.length} ok in ${totalMs}ms`);
    console.log('────────────────────────────────────────────────\n');

    if (okCount < results.length) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('\n💥 Demo seed FATAL:', err);
  process.exit(1);
});
