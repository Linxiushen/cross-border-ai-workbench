/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — stream B: Agentic.
//
// Seeds Conversation + AgentRunTrace rows so the agent traces / conversations
// surface has visible data.
//
// Signature: seedAgentic(prisma, { tenantId, userId })
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient } from '@prisma/client';

interface ConvSpec {
  title: string;
  pinned?: boolean;
  ageDays: number;
  traces?: {
    model: string;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    durationMs: number;
    status: 'done' | 'failed' | 'running';
  }[];
}

const CONVERSATIONS: readonly ConvSpec[] = [
  {
    title: 'Write a listing for cork yoga mat',
    pinned: true,
    ageDays: 1,
    traces: [
      { model: 'claude-sonnet', tokensIn: 1200, tokensOut: 380, costUsd: 0.012, durationMs: 4200, status: 'done' },
    ],
  },
  {
    title: 'Analyze reviews for damascus knife block',
    ageDays: 2,
    traces: [
      { model: 'claude-sonnet', tokensIn: 3400, tokensOut: 820, costUsd: 0.034, durationMs: 8100, status: 'done' },
      { model: 'claude-haiku', tokensIn: 1500, tokensOut: 240, costUsd: 0.004, durationMs: 1600, status: 'done' },
    ],
  },
  {
    title: 'Negative keyword sweep — March campaigns',
    ageDays: 3,
    traces: [
      { model: 'claude-haiku', tokensIn: 5200, tokensOut: 620, costUsd: 0.011, durationMs: 3300, status: 'done' },
    ],
  },
  {
    title: 'Failed: parse competitor listing JSON',
    ageDays: 4,
    traces: [
      { model: 'claude-haiku', tokensIn: 700, tokensOut: 0, costUsd: 0.001, durationMs: 900, status: 'failed' },
    ],
  },
  {
    title: 'Brainstorm bundle SKUs for Q3 launch',
    ageDays: 6,
    traces: [
      { model: 'claude-opus', tokensIn: 2200, tokensOut: 940, costUsd: 0.085, durationMs: 12400, status: 'done' },
    ],
  },
];

export async function seedAgentic(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<void> {
  console.log(
    `[agentic] seeding for tenant=${ctx.tenantId.slice(0, 8)} user=${ctx.userId.slice(0, 8)}`,
  );

  let convs = 0;
  let traces = 0;

  for (const spec of CONVERSATIONS) {
    try {
      // Conversation has no unique key beyond id — find by (tenantId,userId,title)
      // then upsert by id.
      const existing = await prisma.conversation.findFirst({
        where: { tenantId: ctx.tenantId, userId: ctx.userId, title: spec.title },
        select: { id: true },
      });
      const createdAt = new Date(Date.now() - spec.ageDays * 24 * 60 * 60 * 1000);
      let convId: string;
      if (existing) {
        convId = existing.id;
        await prisma.conversation.update({
          where: { id: convId },
          data: { pinned: spec.pinned ?? false, lastMessageAt: createdAt },
        });
      } else {
        const created = await prisma.conversation.create({
          data: {
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            title: spec.title,
            pinned: spec.pinned ?? false,
            createdAt,
            lastMessageAt: createdAt,
          },
          select: { id: true },
        });
        convId = created.id;
      }
      convs += 1;

      // Wipe & reinsert traces — they're a thin demo signal, not user data.
      const existingTraceCount = await prisma.agentRunTrace.count({
        where: { tenantId: ctx.tenantId, conversationId: convId },
      });
      if (existingTraceCount === 0) {
        for (let i = 0; i < (spec.traces ?? []).length; i++) {
          const t = spec.traces![i];
          const startedAt = new Date(createdAt.getTime() + i * 60_000);
          const endedAt = new Date(startedAt.getTime() + t.durationMs);
          try {
            await prisma.agentRunTrace.create({
              data: {
                tenantId: ctx.tenantId,
                conversationId: convId,
                model: t.model,
                totalTokensIn: t.tokensIn,
                totalTokensOut: t.tokensOut,
                totalCostUsd: t.costUsd,
                durationMs: t.durationMs,
                status: t.status,
                startedAt,
                endedAt: t.status === 'running' ? null : endedAt,
                errorReason: t.status === 'failed' ? 'JSON parse error at line 14' : null,
              },
            });
            traces += 1;
          } catch (err) {
            console.warn(`  [agentic] trace SKIP: ${(err as Error).message}`);
          }
        }
      } else {
        traces += existingTraceCount;
      }

      console.log(`  [agentic] conv ok: "${spec.title.slice(0, 40)}"`);
    } catch (err) {
      console.warn(`  [agentic] conv SKIP "${spec.title}": ${(err as Error).message}`);
    }
  }

  console.log(`[agentic] DONE conversations=${convs} traces=${traces}`);
}
