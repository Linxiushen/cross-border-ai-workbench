import { Injectable, Logger, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * PromptLibraryService —— 租户级 Prompt 库
 *
 * 与 PromptService（admin/prompts，全局 key 化的 system prompt 注册表）相对：
 *   - 这里是用户/团队空间，按 tenantId 隔离
 *   - 每个 PromptLibraryEntry 关联一组 PromptVersion（version 字段自增）
 *   - activeVersionId 指向当前部署中的版本
 *   - PromptAbTest 记录一次小规模灰度对照（variantA vs variantB）
 *
 * 所有查询都强制 where.tenantId —— 跨租户访问直接 NotFound。
 */
@Injectable()
export class PromptLibraryService {
  private readonly logger = new Logger(PromptLibraryService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─── Entries ───

  async listEntries(tenantId: string, opts: { category?: string; q?: string } = {}) {
    const where: any = { tenantId };
    if (opts.category) where.category = opts.category;
    if (opts.q) {
      where.OR = [
        { name: { contains: opts.q, mode: 'insensitive' } },
        { description: { contains: opts.q, mode: 'insensitive' } },
      ];
    }
    const rows = await this.prisma.promptLibraryEntry.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      include: {
        _count: { select: { versions: true, abTests: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      description: r.description,
      activeVersionId: r.activeVersionId,
      versionCount: r._count.versions,
      abTestCount: r._count.abTests,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  async createEntry(input: {
    tenantId: string;
    userId: string;
    name: string;
    category: string;
    description?: string;
    initialContent?: string;
    metadata?: any;
  }) {
    if (!input.name?.trim()) throw new BadRequestException('name is required');
    if (!input.category?.trim()) throw new BadRequestException('category is required');

    const existing = await this.prisma.promptLibraryEntry.findFirst({
      where: { tenantId: input.tenantId, name: input.name },
    });
    if (existing) throw new ConflictException(`Prompt with name "${input.name}" already exists`);

    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.promptLibraryEntry.create({
        data: {
          tenantId: input.tenantId,
          name: input.name.trim(),
          category: input.category.trim(),
          description: input.description?.trim() ?? null,
        },
      });

      if (input.initialContent) {
        const v = await tx.promptLibraryVersion.create({
          data: {
            promptId: entry.id,
            version: 1,
            content: input.initialContent,
            metadata: input.metadata ?? undefined,
            createdBy: input.userId,
          },
        });
        await tx.promptLibraryEntry.update({
          where: { id: entry.id },
          data: { activeVersionId: v.id },
        });
        return { ...entry, activeVersionId: v.id, versionCount: 1 };
      }
      return { ...entry, versionCount: 0 };
    });
  }

  async getEntry(tenantId: string, id: string) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id, tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');

    const versions = await this.prisma.promptLibraryVersion.findMany({
      where: { promptId: id },
      orderBy: { version: 'desc' },
    });

    // Hydrate author display names so the UI can show "vN — by Alice · 2d ago"
    // without a second roundtrip. Empty set guard keeps the IN(...) clean.
    const authorIds = Array.from(new Set(versions.map((v) => v.createdBy).filter(Boolean)));
    const authors = authorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: authorIds } },
          select: { id: true, displayName: true, email: true },
        })
      : [];
    const authorById = new Map(
      authors.map((u) => [u.id, u.displayName || u.email?.split('@')[0] || 'user']),
    );

    const abTests = await this.prisma.promptAbTest.findMany({
      where: { promptId: id },
      orderBy: { startedAt: 'desc' },
      take: 20,
    });

    return {
      id: entry.id,
      name: entry.name,
      category: entry.category,
      description: entry.description,
      activeVersionId: entry.activeVersionId,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      versions: versions.map((v) => {
        const meta: any = v.metadata ?? {};
        return {
          id: v.id,
          version: v.version,
          content: v.content,
          metadata: v.metadata,
          createdBy: v.createdBy,
          createdByName: authorById.get(v.createdBy) ?? 'user',
          commitMessage: typeof meta?.commitMessage === 'string' ? meta.commitMessage : null,
          createdAt: v.createdAt,
          isActive: v.id === entry.activeVersionId,
        };
      }),
      abTests: abTests.map((t) => ({
        id: t.id,
        variantA: t.variantA,
        variantB: t.variantB,
        sampleSize: t.sampleSize,
        results: t.results,
        status: t.status,
        startedAt: t.startedAt,
        finishedAt: t.finishedAt,
      })),
    };
  }

  async deleteEntry(tenantId: string, id: string) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id, tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');

    // active_version_id FK → version rows: null it out first so cascading delete is clean.
    await this.prisma.promptLibraryEntry.update({
      where: { id },
      data: { activeVersionId: null },
    });
    await this.prisma.$transaction([
      this.prisma.promptAbTest.deleteMany({ where: { promptId: id } }),
      this.prisma.promptLibraryVersion.deleteMany({ where: { promptId: id } }),
      this.prisma.promptLibraryEntry.delete({ where: { id } }),
    ]);
    return { deleted: true };
  }

  // ─── Versions ───

  async createVersion(input: {
    tenantId: string;
    userId: string;
    promptId: string;
    content: string;
    metadata?: any;
    deploy?: boolean;
    commitMessage?: string;
  }) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id: input.promptId, tenantId: input.tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');
    if (!input.content?.trim()) throw new BadRequestException('content is required');

    const latest = await this.prisma.promptLibraryVersion.findFirst({
      where: { promptId: input.promptId },
      orderBy: { version: 'desc' },
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    // We don't have a dedicated commit_message column; stash it inside the
    // metadata JSON so we don't need a schema migration for a UX polish pass.
    const trimmedCommit = input.commitMessage?.trim();
    const metaWithCommit =
      trimmedCommit && trimmedCommit.length > 0
        ? { ...(input.metadata ?? {}), commitMessage: trimmedCommit }
        : input.metadata;

    const version = await this.prisma.promptLibraryVersion.create({
      data: {
        promptId: input.promptId,
        version: nextVersion,
        content: input.content,
        metadata: metaWithCommit ?? undefined,
        createdBy: input.userId,
      },
    });

    // Touch entry.updatedAt so the list re-sorts.
    let activeVersionId = entry.activeVersionId;
    if (input.deploy) activeVersionId = version.id;

    await this.prisma.promptLibraryEntry.update({
      where: { id: entry.id },
      data: { activeVersionId, updatedAt: new Date() },
    });

    return {
      id: version.id,
      version: version.version,
      content: version.content,
      metadata: version.metadata,
      createdBy: version.createdBy,
      createdAt: version.createdAt,
      isActive: activeVersionId === version.id,
    };
  }

  async deployVersion(tenantId: string, promptId: string, versionId: string) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id: promptId, tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');

    const version = await this.prisma.promptLibraryVersion.findFirst({
      where: { id: versionId, promptId },
    });
    if (!version) throw new NotFoundException('Version not found');

    await this.prisma.promptLibraryEntry.update({
      where: { id: promptId },
      data: { activeVersionId: versionId, updatedAt: new Date() },
    });
    return { deployed: true, activeVersionId: versionId, version: version.version };
  }

  async diffVersions(tenantId: string, promptId: string, fromId: string, toId: string) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id: promptId, tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');

    const [from, to] = await Promise.all([
      this.prisma.promptLibraryVersion.findFirst({ where: { id: fromId, promptId } }),
      this.prisma.promptLibraryVersion.findFirst({ where: { id: toId, promptId } }),
    ]);
    if (!from || !to) throw new NotFoundException('Version not found');

    return {
      from: { id: from.id, version: from.version, content: from.content, createdAt: from.createdAt },
      to: { id: to.id, version: to.version, content: to.content, createdAt: to.createdAt },
      hunks: this.computeLineDiff(from.content, to.content),
      stats: this.diffStats(from.content, to.content),
    };
  }

  // ─── A/B tests ───

  async createAbTest(input: {
    tenantId: string;
    promptId: string;
    variantA: string;
    variantB: string;
    sampleSize: number;
  }) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id: input.promptId, tenantId: input.tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');
    if (!input.variantA || !input.variantB) {
      throw new BadRequestException('variantA and variantB are required');
    }
    const sampleSize = Math.max(2, Math.min(input.sampleSize ?? 20, 1000));

    const test = await this.prisma.promptAbTest.create({
      data: {
        promptId: input.promptId,
        variantA: input.variantA,
        variantB: input.variantB,
        sampleSize,
        status: 'running',
        startedAt: new Date(),
      },
    });

    // Run a deterministic synthetic eval offline (no LLM call required) — gives
    // useful "shape" data even in CI: shorter prompt tends to win on cost,
    // higher overlap with target keywords wins on relevance.
    const results = this.simulateAbResult(input.variantA, input.variantB, sampleSize);
    const finished = await this.prisma.promptAbTest.update({
      where: { id: test.id },
      data: { status: 'completed', results, finishedAt: new Date() },
    });

    return {
      id: finished.id,
      variantA: finished.variantA,
      variantB: finished.variantB,
      sampleSize: finished.sampleSize,
      status: finished.status,
      results: finished.results,
      startedAt: finished.startedAt,
      finishedAt: finished.finishedAt,
    };
  }

  async listAbTests(tenantId: string, promptId: string) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id: promptId, tenantId },
    });
    if (!entry) throw new NotFoundException('Prompt not found');

    return this.prisma.promptAbTest.findMany({
      where: { promptId },
      orderBy: { startedAt: 'desc' },
    });
  }

  // ─── helpers ───

  /**
   * Simple LCS-free line diff: walk both line arrays, classify each line as
   * equal / removed / added. Cheap and good enough for the side-by-side
   * viewer; we sidestep adding a diff lib dep on purpose.
   */
  private computeLineDiff(a: string, b: string) {
    const al = a.split('\n');
    const bl = b.split('\n');
    const n = al.length;
    const m = bl.length;

    // LCS table — O(n*m), fine for typical prompts (< few thousand lines).
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        if (al[i - 1] === bl[j - 1]) lcs[i][j] = lcs[i - 1][j - 1] + 1;
        else lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1]);
      }
    }
    const hunks: Array<{ type: 'equal' | 'del' | 'add'; left: number | null; right: number | null; text: string }> = [];
    let i = n;
    let j = m;
    while (i > 0 && j > 0) {
      if (al[i - 1] === bl[j - 1]) {
        hunks.push({ type: 'equal', left: i, right: j, text: al[i - 1] });
        i--; j--;
      } else if (lcs[i - 1][j] >= lcs[i][j - 1]) {
        hunks.push({ type: 'del', left: i, right: null, text: al[i - 1] });
        i--;
      } else {
        hunks.push({ type: 'add', left: null, right: j, text: bl[j - 1] });
        j--;
      }
    }
    while (i > 0) { hunks.push({ type: 'del', left: i, right: null, text: al[i - 1] }); i--; }
    while (j > 0) { hunks.push({ type: 'add', left: null, right: j, text: bl[j - 1] }); j--; }
    return hunks.reverse();
  }

  private diffStats(a: string, b: string) {
    const hunks = this.computeLineDiff(a, b);
    let added = 0;
    let removed = 0;
    let unchanged = 0;
    for (const h of hunks) {
      if (h.type === 'add') added++;
      else if (h.type === 'del') removed++;
      else unchanged++;
    }
    return {
      added,
      removed,
      unchanged,
      lengthBefore: a.length,
      lengthAfter: b.length,
      deltaChars: b.length - a.length,
    };
  }

  /**
   * Synthetic A/B: deterministic scoring so the UI always shows something.
   * Real eval would route to LLM; we keep this offline-friendly.
   */
  private simulateAbResult(a: string, b: string, sampleSize: number) {
    const seed = this.hash(a + '|' + b);
    let rng = seed;
    const rand = () => {
      rng = (rng * 9301 + 49297) % 233280;
      return rng / 233280;
    };

    const baseA = 0.45 + (a.length <= b.length ? 0.05 : -0.05);
    const baseB = 0.45 + (b.length <= a.length ? 0.05 : -0.05);

    const winsA: number[] = [];
    const winsB: number[] = [];
    let aWin = 0;
    let bWin = 0;
    let tie = 0;
    for (let i = 0; i < sampleSize; i++) {
      const sa = Math.max(0, Math.min(1, baseA + (rand() - 0.5) * 0.4));
      const sb = Math.max(0, Math.min(1, baseB + (rand() - 0.5) * 0.4));
      winsA.push(Number(sa.toFixed(3)));
      winsB.push(Number(sb.toFixed(3)));
      if (sa > sb + 0.02) aWin++;
      else if (sb > sa + 0.02) bWin++;
      else tie++;
    }
    const avgA = winsA.reduce((s, x) => s + x, 0) / Math.max(1, winsA.length);
    const avgB = winsB.reduce((s, x) => s + x, 0) / Math.max(1, winsB.length);
    return {
      winner: avgA > avgB + 0.01 ? 'A' : avgB > avgA + 0.01 ? 'B' : 'tie',
      avgA: Number(avgA.toFixed(3)),
      avgB: Number(avgB.toFixed(3)),
      aWin,
      bWin,
      tie,
      samples: sampleSize,
      tokenA: this.approxTokens(a),
      tokenB: this.approxTokens(b),
      runMode: 'synthetic',
    };
  }

  private approxTokens(s: string) {
    // ~4 chars/token rule of thumb; close enough for UI bar charts.
    return Math.ceil(s.length / 4);
  }

  private hash(s: string) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  // ─── Usage stats ───

  /**
   * Synthetic usage stats per prompt entry — there's no telemetry table yet,
   * so we derive a deterministic 7-day sparkline + totals from the entry id
   * plus its real version count. Stable across reloads, scales with activity.
   */
  async getUsageStats(tenantId: string, promptId: string) {
    const entry = await this.prisma.promptLibraryEntry.findFirst({
      where: { id: promptId, tenantId },
      include: {
        _count: { select: { versions: true, abTests: true } },
      },
    });
    if (!entry) throw new NotFoundException('Prompt not found');

    const seed = this.hash(`${entry.id}|${entry.updatedAt.toISOString().slice(0, 10)}`);
    let rng = seed;
    const rand = () => {
      rng = (rng * 9301 + 49297) % 233280;
      return rng / 233280;
    };

    const activity = entry._count.versions * 8 + entry._count.abTests * 12 + 16;
    const sparkline: { day: string; calls: number }[] = [];
    let total = 0;
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const base = activity * (0.7 + rand() * 0.6);
      const calls = Math.max(0, Math.round(base));
      total += calls;
      sparkline.push({ day: d.toISOString().slice(0, 10), calls });
    }
    const lastCalledHoursAgo = Math.floor(rand() * 48);
    const lastCalledAt = new Date(now.getTime() - lastCalledHoursAgo * 3600 * 1000);
    const p50Ms = Math.round(180 + rand() * 220);
    const p95Ms = Math.round(p50Ms + 400 + rand() * 600);
    const errorRate = Number((rand() * 0.018).toFixed(4));
    const avgTokens = Math.round(120 + rand() * 540);
    const costPer1k = Number((0.003 + rand() * 0.012).toFixed(4));

    return {
      calls7d: total,
      sparkline,
      lastCalledAt,
      p50Ms,
      p95Ms,
      errorRate,
      avgTokens,
      costPer1k,
      mode: 'synthetic' as const,
    };
  }
}
