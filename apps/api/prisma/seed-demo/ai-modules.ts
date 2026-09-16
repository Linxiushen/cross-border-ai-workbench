/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — stream A: AI Modules / Prompt Lab.
//
// Populates PromptLibraryEntry + PromptLibraryVersion so the prompt-lab
// surface has rows. Idempotent via composite unique [tenantId, name].
//
// Signature: seedAiModules(prisma, { tenantId, userId })
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient } from '@prisma/client';

interface PromptSpec {
  name: string;
  category: string;
  description: string;
  versions: { content: string; metadata?: Record<string, unknown> }[];
}

const PROMPTS: readonly PromptSpec[] = [
  {
    name: 'listing-title-generator',
    category: 'listing',
    description: 'Generate Amazon listing titles optimized for search relevance.',
    versions: [
      {
        content:
          'You are an Amazon listing expert. Given product attributes, produce a title <=200 chars.\n\nInputs:\n- Brand\n- Product type\n- Key features (3-5)\n- Target marketplace\n\nOutput: a single title line, no quotes.',
        metadata: { model: 'claude-haiku', maxTokens: 300 },
      },
      {
        content:
          'You write Amazon titles that rank. Use the brand + main keyword + 3 differentiators within 200 chars.\nIf brand name is too long, abbreviate it tastefully.',
        metadata: { model: 'claude-haiku', maxTokens: 400 },
      },
    ],
  },
  {
    name: 'bullet-points-writer',
    category: 'listing',
    description: 'Write 5 Amazon bullet points highlighting benefits.',
    versions: [
      {
        content:
          'Write exactly 5 Amazon bullet points. Each bullet starts with a CAPITALIZED benefit phrase, then a colon, then a benefit-led sentence. Keep each bullet <=200 chars.',
        metadata: { model: 'claude-sonnet', maxTokens: 800 },
      },
    ],
  },
  {
    name: 'review-summary',
    category: 'analysis',
    description: 'Summarize a batch of Amazon reviews into pros, cons, and themes.',
    versions: [
      {
        content:
          'Summarize the following reviews into JSON with keys: pros[], cons[], themes[], suggestedFixes[]. Be concise; avoid duplicates.',
        metadata: { model: 'claude-sonnet', responseFormat: 'json' },
      },
    ],
  },
  {
    name: 'keyword-cluster',
    category: 'analysis',
    description: 'Cluster keywords by buyer intent.',
    versions: [
      {
        content:
          'Given a list of seed keywords, cluster them into 3-7 buyer-intent groups. For each group, name it and list members.',
        metadata: { model: 'claude-sonnet' },
      },
    ],
  },
  {
    name: 'ppc-negative-keyword-suggester',
    category: 'ppc',
    description: 'Suggest negative keywords from a search-term report.',
    versions: [
      {
        content:
          'Read this PPC search-term report. For terms with >20 clicks and 0 conversions, suggest negative-keyword candidates with rationale.',
        metadata: { model: 'claude-haiku' },
      },
    ],
  },
];

export async function seedAiModules(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<void> {
  console.log(
    `[ai-modules] seeding for tenant=${ctx.tenantId.slice(0, 8)} user=${ctx.userId.slice(0, 8)}`,
  );

  let prompts = 0;
  let versions = 0;

  for (const spec of PROMPTS) {
    try {
      const entry = await prisma.promptLibraryEntry.upsert({
        where: { tenantId_name: { tenantId: ctx.tenantId, name: spec.name } },
        create: {
          tenantId: ctx.tenantId,
          name: spec.name,
          category: spec.category,
          description: spec.description,
        },
        update: {
          category: spec.category,
          description: spec.description,
        },
      });
      prompts += 1;

      for (let i = 0; i < spec.versions.length; i++) {
        const v = spec.versions[i];
        try {
          await prisma.promptLibraryVersion.upsert({
            where: { promptId_version: { promptId: entry.id, version: i + 1 } },
            create: {
              promptId: entry.id,
              version: i + 1,
              content: v.content,
              metadata: (v.metadata ?? {}) as any,
              createdBy: ctx.userId,
            },
            update: {
              content: v.content,
              metadata: (v.metadata ?? {}) as any,
            },
          });
          versions += 1;
        } catch (err) {
          console.warn(
            `  [ai-modules] version SKIP ${spec.name} v${i + 1}: ${(err as Error).message}`,
          );
        }
      }

      // Activate the latest version.
      try {
        const latest = await prisma.promptLibraryVersion.findFirst({
          where: { promptId: entry.id },
          orderBy: { version: 'desc' },
          select: { id: true },
        });
        if (latest) {
          await prisma.promptLibraryEntry.update({
            where: { id: entry.id },
            data: { activeVersionId: latest.id },
          });
        }
      } catch {
        // non-fatal
      }

      console.log(`  [ai-modules] prompt ok: ${spec.name} (${spec.versions.length} versions)`);
    } catch (err) {
      console.warn(`  [ai-modules] prompt SKIP ${spec.name}: ${(err as Error).message}`);
    }
  }

  console.log(`[ai-modules] DONE prompts=${prompts} versions=${versions}`);
}
