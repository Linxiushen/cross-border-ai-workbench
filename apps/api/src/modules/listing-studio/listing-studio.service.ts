import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { WebSearchService } from '../web-search/web-search.service';
import {
  CreateDraftDto,
  GenerateCopyDto,
  AuditDraftDto,
  ListDraftsQueryDto,
  FinalizeDraftDto,
  SaveDraftVersionDto,
} from './dto/listing-studio.dto';

/**
 * ListingStudioService — AI 写文案 + COSMO/Rufus 审计 + 发布交接
 *
 * 设计要点:
 *   - 复用 schema.prisma 里已有的 `Listing` + `ListingVersion` 孤立模型作为最终落点;
 *     每次 `generateCopy` 都 upsert 一个 Listing(by tenant+asin or tenant+ephemeral key)
 *     并 append 新 ListingVersion(versionNo 自增).
 *   - 引入两个新模型: ListingDraft / ListingAuditReport(详见 schema 块, wire-up 阶段插入).
 *   - 所有查询都 scoped 到 tenantId,任何路径里若 record.tenantId !== tenantId → ForbiddenException.
 *   - 真实 LLM 走 StructuredOutputService → Claude tool_use 强 schema,无手撕 JSON parse.
 *   - 审计输出 6 维 COSMO 子分(content / optimization / search-terms / merchandising / offers).
 *
 * Tradeoffs:
 *   - prompt-lab + rag 是可选增强 — 这里先用内联 system prompt + seedKeywords 当 "knowledge",
 *     后续 wire-up 阶段可注入 PromptLabService.render('listing.copy.v1', vars) 替换;
 *     这样 MVP 不引入跨模块依赖也能跑通真实 LLM.
 *   - 本地保存、审计、定稿与外部上架分开。未实现的发布接口明确拒绝，不伪造 live 状态。
 */
@Injectable()
export class ListingStudioService {
  private readonly logger = new Logger(ListingStudioService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly structured: StructuredOutputService,
    private readonly moduleRef: ModuleRef,
  ) {}

  // ────────────────────────────────────────────────────────────────────────────
  // CRUD: draft
  // ────────────────────────────────────────────────────────────────────────────

  async createDraft(tenantId: string, userId: string, dto: CreateDraftDto) {
    const draft = await this.prisma.listingDraft.create({
      data: {
        tenantId,
        userId,
        asin: dto.asin ?? null,
        marketplace: dto.marketplace,
        seedKeywords: dto.seedKeywords,
        productFeatures: dto.productFeatures,
        brand: dto.brand ?? null,
        category: dto.category ?? null,
        status: 'draft',
      },
    });
    this.logger.log(
      `createDraft tenant=${tenantId} draft=${draft.id} marketplace=${dto.marketplace} kw=${dto.seedKeywords.length}`,
    );
    return draft;
  }

  async listDrafts(tenantId: string, query: ListDraftsQueryDto) {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const where: any = { tenantId };
    if (query.status) where.status = query.status;
    if (query.cursor) {
      const t = new Date(query.cursor);
      if (!isNaN(t.getTime())) where.createdAt = { lt: t };
    }
    const rows = await this.prisma.listingDraft.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return {
      items: rows,
      nextCursor: rows.length === limit ? rows[rows.length - 1].createdAt.toISOString() : null,
    };
  }

  async getDraft(tenantId: string, draftId: string) {
    const draft = await this.prisma.listingDraft.findUnique({ where: { id: draftId } });
    if (!draft) throw new NotFoundException('draft not found');
    if (draft.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');

    // latest version (if any) + its audit report (if any)
    let latestVersion = null as any;
    let latestAudit = null as any;
    if (draft.listingId) {
      latestVersion = await this.prisma.listingVersion.findFirst({
        where: { listingId: draft.listingId },
        orderBy: { versionNo: 'desc' },
      });
      if (latestVersion) {
        latestAudit = await this.prisma.listingAuditReport.findFirst({
          where: { tenantId, listingVersionId: latestVersion.id },
          orderBy: { createdAt: 'desc' },
        });
      }
    }
    return { draft, latestVersion, latestAudit };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Generate: LLM writes title / bullets / description / backend search-terms
  // ────────────────────────────────────────────────────────────────────────────

  async generateCopy(
    tenantId: string,
    userId: string,
    draftId: string,
    opts: GenerateCopyDto,
  ) {
    const draft = await this.prisma.listingDraft.findUnique({ where: { id: draftId } });
    if (!draft) throw new NotFoundException('draft not found');
    if (draft.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');

    const seedKeywords = asStringArray(draft.seedKeywords);
    const productFeatures = asStringArray(draft.productFeatures);
    if (productFeatures.length === 0) {
      throw new BadRequestException('draft has no productFeatures — cannot generate copy');
    }

    const tone = opts.tone ?? 'premium, benefit-led, clear';
    const system =
      'You are a senior Amazon Listing copywriter. ' +
      'Write Amazon-compliant copy that maximises both organic indexation and conversion. ' +
      'Hard rules: title ≤ 200 chars, no ALL-CAPS shouting, no claims that violate Amazon policy ' +
      '(no "best", no medical, no competitor names). Bullets MUST be benefit-led, not feature-led. ' +
      'Backend search-terms ≤ 250 bytes total, lower-case, space-separated, no commas, no duplicates ' +
      'of words already in the title. Use only the provided seed keywords + features.';

    const user = [
      `Marketplace: ${draft.marketplace}`,
      draft.brand ? `Brand: ${draft.brand}` : null,
      draft.category ? `Category: ${draft.category}` : null,
      draft.asin ? `Refresh of ASIN: ${draft.asin}` : null,
      `Tone: ${tone}`,
      '',
      'Seed keywords (use at least the top 8):',
      seedKeywords.slice(0, 50).map((k) => `- ${k}`).join('\n'),
      '',
      'Product features (translate each into one benefit-led bullet if possible):',
      productFeatures.map((f) => `- ${f}`).join('\n'),
    ]
      .filter(Boolean)
      .join('\n');

    const schema = {
      type: 'object' as const,
      properties: {
        title: { type: 'string', maxLength: 200 },
        bullets: {
          type: 'array',
          items: { type: 'string', maxLength: 500 },
          minItems: 5,
          maxItems: 5,
        },
        description: { type: 'string', maxLength: 2000 },
        backendKeywords: { type: 'string', maxLength: 250 },
        rationale: { type: 'string', maxLength: 600 },
      },
      required: ['title', 'bullets', 'description', 'backendKeywords'],
    };

    const r = await this.structured.complete<{
      title: string;
      bullets: string[];
      description: string;
      backendKeywords: string;
      rationale?: string;
    }>({
      system,
      user,
      schema,
      toolName: 'emit_listing_copy',
      model: opts.modelTier ?? 'sonnet',
      maxRetries: 2,
      tenantId,
      userId,
      reasonTag: 'listing_studio.generate',
    });
    if (!r.ok) throw new BadRequestException(`LLM generation failed: ${r.error}`);

    const out = r.data;
    if (!Array.isArray(out.bullets) || out.bullets.length < 5) {
      throw new BadRequestException('LLM returned fewer than 5 bullets');
    }

    // upsert Listing (tenant-scoped), append a new ListingVersion
    const listing = await this.upsertListing(tenantId, draft);

    const last = await this.prisma.listingVersion.findFirst({
      where: { listingId: listing.id },
      orderBy: { versionNo: 'desc' },
      select: { versionNo: true },
    });
    const nextVersionNo = (last?.versionNo ?? 0) + 1;

    const version = await this.prisma.listingVersion.create({
      data: {
        listingId: listing.id,
        versionNo: nextVersionNo,
        title: out.title,
        bullets: out.bullets.slice(0, 5),
        description: out.description,
        searchTerms: out.backendKeywords,
        brand: draft.brand ?? null,
        attributes: { rationale: out.rationale ?? null, modelTier: opts.modelTier ?? 'sonnet' },
        generatedBy: 'listing-studio',
        generationPrompt: user.slice(0, 4000),
      },
    });
    await this.prisma.listing.update({
      where: { id: listing.id },
      data: { currentVersionId: version.id },
    });
    await this.prisma.listingDraft.update({
      where: { id: draft.id },
      data: { listingId: listing.id, status: 'generated' },
    });

    return version;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Audit: LLM-as-judge against COSMO/Rufus rubric
  // ────────────────────────────────────────────────────────────────────────────

  async auditDraft(
    tenantId: string,
    userId: string,
    draftId: string,
    dto: AuditDraftDto = {},
  ) {
    const draft = await this.prisma.listingDraft.findUnique({ where: { id: draftId } });
    if (!draft) throw new NotFoundException('draft not found');
    if (draft.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');
    if (!draft.listingId) {
      throw new BadRequestException('draft has no generated version yet — call /generate first');
    }
    const version = await this.prisma.listingVersion.findFirst({
      where: { listingId: draft.listingId },
      orderBy: { versionNo: 'desc' },
    });
    if (!version) throw new NotFoundException('no ListingVersion to audit');

    const keywordBank =
      (dto.keywordBank && dto.keywordBank.length > 0
        ? dto.keywordBank
        : asStringArray(draft.seedKeywords)) ?? [];

    const coverage = this.computeKeywordCoverageSync(
      `${version.title ?? ''}\n${(version.bullets ?? []).join('\n')}\n${version.description ?? ''}\n${version.searchTerms ?? ''}`,
      keywordBank,
    );

    // ── Grounding: pull REAL competitor listings / shopper questions so the Rufus
    // sub-score + recommendations are judged against actual market context, not the
    // model's imagination. Honest fallback: when no provider / no hits → grounded=false
    // and we keep the ungrounded LLM-judge behavior + 'estimated' provenance. ──
    const ws = this.moduleRef.get(WebSearchService, { strict: false }) as WebSearchService | undefined;
    const grounding =
      ws?.isConfigured()
        ? await ws.groundingBlock(
            `Amazon ${draft.marketplace} top listings for ${draft.brand ?? ''} ${
              version.title ?? keywordBank.slice(0, 3).join(' ')
            } shopper questions reviews 2025 COSMO Rufus`,
            { count: 5, market: draft.marketplace },
          )
        : null;
    const grounded = !!(grounding && grounding.text);

    // COSMO/Rufus rubric — six sub-scores 0..100
    const system =
      'You audit Amazon listings against the COSMO + Rufus rubric. ' +
      'COSMO measures: (1) Content Quality, (2) Optimization (indexation), (3) Search Terms efficiency, ' +
      '(4) Merchandising / image-readiness, (5) Offer / pricing signal, (6) Rufus answer-engine compatibility ' +
      '(does the bullets/description directly answer common shopper questions?). ' +
      'Score each 0-100. Give a single overall cosmoScore = weighted mean (weights: 25/25/15/10/10/15). ' +
      'List specific, actionable recommendations ("insert keyword X into bullet 3"). Be terse and concrete.' +
      (grounded
        ? ' A "REAL MARKET CONTEXT" block of live competitor listings / shopper questions is provided below — ' +
          'USE IT to judge the Rufus answer-coverage sub-score (does this draft answer the questions real shoppers ' +
          'are asking?) and to make recommendations concrete (cite the gap vs. what competitors / shoppers expect). ' +
          'Only rely on signals that actually appear in that block; do NOT invent ASIN, BSR, or exact search volumes.'
        : '');

    const user = [
      `Marketplace: ${draft.marketplace}`,
      draft.brand ? `Brand: ${draft.brand}` : null,
      `Keyword bank size: ${keywordBank.length}; pre-computed missing keywords: ${coverage.missing.slice(0, 40).join(', ') || 'none'}`,
      '',
      `TITLE:\n${version.title ?? '(empty)'}`,
      '',
      `BULLETS:\n${(version.bullets ?? []).map((b, i) => `${i + 1}. ${b}`).join('\n')}`,
      '',
      `DESCRIPTION:\n${version.description ?? '(empty)'}`,
      '',
      `BACKEND SEARCH TERMS:\n${version.searchTerms ?? '(empty)'}`,
      grounded
        ? `\nREAL MARKET CONTEXT (competitor listings / shopper questions — use to judge Rufus answer-coverage + make recommendations concrete):\n${grounding!.text}`
        : null,
    ]
      .filter(Boolean)
      .join('\n');

    const schema = {
      type: 'object' as const,
      properties: {
        cosmoScore: { type: 'integer', minimum: 0, maximum: 100 },
        sectionScores: {
          type: 'object',
          properties: {
            contentQuality: { type: 'integer', minimum: 0, maximum: 100 },
            optimization: { type: 'integer', minimum: 0, maximum: 100 },
            searchTerms: { type: 'integer', minimum: 0, maximum: 100 },
            merchandising: { type: 'integer', minimum: 0, maximum: 100 },
            offers: { type: 'integer', minimum: 0, maximum: 100 },
            rufus: { type: 'integer', minimum: 0, maximum: 100 },
          },
          required: [
            'contentQuality',
            'optimization',
            'searchTerms',
            'merchandising',
            'offers',
            'rufus',
          ],
        },
        recommendations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              severity: { type: 'string', enum: ['high', 'medium', 'low'] },
              section: { type: 'string' },
              suggestion: { type: 'string', maxLength: 400 },
            },
            required: ['severity', 'section', 'suggestion'],
          },
          maxItems: 12,
        },
        missingKeywords: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      required: ['cosmoScore', 'sectionScores', 'recommendations'],
    };

    const r = await this.structured.complete<{
      cosmoScore: number;
      sectionScores: Record<string, number>;
      recommendations: Array<{ severity: string; section: string; suggestion: string }>;
      missingKeywords?: string[];
    }>({
      system,
      user,
      schema,
      toolName: 'emit_listing_audit',
      model: 'sonnet',
      maxRetries: 2,
      tenantId,
      userId,
      reasonTag: 'listing_studio.audit',
    });
    if (!r.ok) throw new BadRequestException(`LLM audit failed: ${r.error}`);
    const out = r.data;

    // merge deterministic missingKeywords with LLM's view (deterministic wins as ground truth)
    const missing = Array.from(
      new Set([...coverage.missing, ...((out.missingKeywords ?? []) as string[])]),
    ).slice(0, 50);

    const report = await this.prisma.listingAuditReport.create({
      data: {
        tenantId,
        listingVersionId: version.id,
        cosmoScore: clampInt(out.cosmoScore, 0, 100),
        sectionScores: out.sectionScores,
        missingKeywords: missing,
        recommendations: out.recommendations,
      },
    });

    await this.prisma.listingDraft.update({
      where: { id: draft.id },
      data: { status: 'audited' },
    });

    return { ...report, coveredKeywords: coverage.covered, grounded };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Deterministic keyword coverage (used standalone + as audit ground-truth)
  // ────────────────────────────────────────────────────────────────────────────

  async computeKeywordCoverage(
    tenantId: string,
    versionId: string,
    keywordBank: string[],
  ): Promise<{ covered: string[]; missing: string[] }> {
    const version = await this.prisma.listingVersion.findUnique({
      where: { id: versionId },
      include: { listing: { select: { tenantId: true } } },
    });
    if (!version) throw new NotFoundException('listing version not found');
    if (version.listing.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');
    const text = `${version.title ?? ''}\n${(version.bullets ?? []).join('\n')}\n${version.description ?? ''}\n${version.searchTerms ?? ''}`;
    return this.computeKeywordCoverageSync(text, keywordBank);
  }

  private computeKeywordCoverageSync(
    text: string,
    keywordBank: string[],
  ): { covered: string[]; missing: string[] } {
    const haystack = text.toLowerCase();
    const covered: string[] = [];
    const missing: string[] = [];
    for (const raw of keywordBank) {
      const k = (raw ?? '').trim().toLowerCase();
      if (!k) continue;
      if (haystack.includes(k)) covered.push(raw);
      else missing.push(raw);
    }
    return { covered, missing };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Local version save / finalization. Neither operation publishes to a marketplace.
  // ────────────────────────────────────────────────────────────────────────────

  async publishDraft(tenantId: string, _userId: string, draftId: string): Promise<never> {
    const draft = await this.prisma.listingDraft.findUnique({ where: { id: draftId } });
    if (!draft) throw new NotFoundException('draft not found');
    if (draft.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');
    throw new BadRequestException({
      code: 'PUBLISHING_UNAVAILABLE',
      message: '真实店铺上架尚未实现。请先保存并审计版本，再使用 /finalize 完成本地内容定稿。',
      externallyPublished: false,
    });
  }

  async saveDraftVersion(tenantId: string, userId: string, draftId: string, dto: SaveDraftVersionDto) {
    if (Buffer.byteLength(dto.searchTerms, 'utf8') > 250) {
      throw new BadRequestException('backend search terms must be at most 250 UTF-8 bytes');
    }
    return this.prisma.$transaction(async (tx) => {
      const { draft, version } = await this.editableVersion(tx, tenantId, draftId, dto.expectedVersionId);
      const saved = await tx.listingVersion.create({
        data: {
          listingId: version.listingId, versionNo: version.versionNo + 1,
          title: dto.title, bullets: dto.bullets, description: dto.description, searchTerms: dto.searchTerms,
          brand: version.brand, images: version.images ?? [], generatedBy: 'manual',
          attributes: { editedBy: userId, editedAt: new Date().toISOString(), sourceVersionId: version.id },
        },
      });
      await tx.listing.update({ where: { id: version.listingId }, data: { currentVersionId: saved.id } });
      await tx.listingDraft.update({ where: { id: draft.id }, data: { status: 'generated' } });
      return saved;
    }, { isolationLevel: 'Serializable' });
  }

  async finalizeDraft(tenantId: string, userId: string, draftId: string, dto: FinalizeDraftDto) {
    return this.prisma.$transaction(async (tx) => {
      const { draft, version } = await this.editableVersion(tx, tenantId, draftId, dto.expectedVersionId);
      const audit = await tx.listingAuditReport.findFirst({
        where: { tenantId, listingVersionId: version.id }, orderBy: { createdAt: 'desc' },
      });
      if (!audit) throw new BadRequestException('请先审计当前已保存版本，再定稿');
      const attributes = version.attributes && typeof version.attributes === 'object' && !Array.isArray(version.attributes)
        ? { ...version.attributes } as Record<string, any> : {};
      delete attributes.publishedAt;
      delete attributes.publishedBy;
      const finalizedAt = attributes.finalizedAt ?? new Date().toISOString();
      await tx.listingVersion.update({
        where: { id: version.id },
        data: { attributes: { ...attributes, finalizedAt, finalizedBy: attributes.finalizedBy ?? userId, auditReportId: audit.id, externallyPublished: false } },
      });
      await tx.listingDraft.update({ where: { id: draft.id }, data: { status: 'audited' } });
      return { finalized: true, listingVersionId: version.id, auditReportId: audit.id, finalizedAt, externallyPublished: false, message: '已完成本地内容定稿，尚未在任何店铺上架。' };
    }, { isolationLevel: 'Serializable' });
  }

  private async editableVersion(tx: any, tenantId: string, draftId: string, expectedVersionId: string) {
    const draft = await tx.listingDraft.findUnique({ where: { id: draftId } });
    if (!draft) throw new NotFoundException('draft not found');
    if (draft.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');
    if (!draft.listingId) throw new BadRequestException('请先生成版本');
    const listing = await tx.listing.findUnique({ where: { id: draft.listingId } });
    if (!listing || listing.tenantId !== tenantId) throw new ForbiddenException('tenant mismatch');
    const version = await tx.listingVersion.findFirst({ where: { listingId: listing.id }, orderBy: { versionNo: 'desc' } });
    if (!version) throw new BadRequestException('no version available');
    if (version.id !== expectedVersionId) throw new BadRequestException('版本已更新，请刷新后重试');
    return { draft, version };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // helpers
  // ────────────────────────────────────────────────────────────────────────────

  private async upsertListing(
    tenantId: string,
    draft: {
      id: string;
      asin: string | null;
      marketplace: string;
      category: string | null;
      listingId: string | null;
    },
  ) {
    if (draft.listingId) {
      const existing = await this.prisma.listing.findUnique({ where: { id: draft.listingId } });
      if (existing && existing.tenantId === tenantId) return existing;
    }
    return this.prisma.listing.create({
      data: {
        tenantId,
        asin: draft.asin,
        marketplace: draft.marketplace,
        category: draft.category,
        status: 'draft',
      },
    });
  }
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return [];
}

function clampInt(n: unknown, lo: number, hi: number): number {
  const x = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
  return Math.max(lo, Math.min(hi, x));
}
