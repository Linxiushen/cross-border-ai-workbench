import { Injectable, Logger, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { abortable } from '../../common/abortable';
import { RetrievalExecutionContext, validateKnowledgeTags, validateRetrievalQuery } from './retrieval-context';

// 分块策略: 每块 ~400 字 + 50 字 overlap，重叠区让"跨段语义"也能被命中
const CHUNK_TARGET_CHARS = 400;
const CHUNK_OVERLAP_CHARS = 50;
const MAX_CHUNKS_PER_DOC = 200;

export interface RetrieveResult {
  chunkId: string;
  docId: string;
  docTitle: string;
  text: string;
  score: number;
  ordinal: number;
  tags: string[];
}

/**
 * RAG (Retrieval-Augmented Generation) 基础设施。
 *
 * 设计:
 *   - ingest(): 切块 → embed → 一次性 createMany 入库
 *   - retrieve(): 用户 query embed → 同 tenant 全 chunks 算 cosine → top-K → 可选 tag 过滤
 *   - 生产切 pgvector: chunks.embedding 改 Unsupported("vector(256)") + 用 <-> 做 ANN，0 业务代码改
 *
 * 分块算法 (chunkText):
 *   - 段落优先：双换行切，太长的段落再用 . 切
 *   - 维持 ~400 字目标 + 50 字 overlap（让跨段语义"骑墙"也能被命中）
 *   - 上限 200 chunks / doc 防超大 PDF 把库炸了
 *
 * 嵌入：embed text （非 HyDE）—— HyDE 走 retrieve 的 hydeAnswer 参数。
 */
@Injectable()
export class RagService {
  private readonly logger = new Logger(RagService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly embedding: EmbeddingService,
  ) {}

  /**
   * 把文本切块并原子发布。任务重试传固定 docId；不同任务或直接上传不按标题去重。
   * docId 只允许服务端构造，不从公开 DTO 接受；对应任务内容必须保持不变。
   */
  async ingest(input: {
    tenantId: string;
    userId?: string;
    title: string;
    text: string;
    source?: string;
    uri?: string;
    tags?: string[];
    mimeType?: string;
    docId?: string;
    signal?: AbortSignal;
  }): Promise<{ docId: string; chunkCount: number }> {
    input.signal?.throwIfAborted();
    validateKnowledgeTags(input.tags);
    if (typeof input.text !== 'string' || input.text.trim().length < 20) {
      throw new BadRequestException('text too short');
    }
    if (input.text.length > 1_000_000) throw new BadRequestException('text exceeds indexing limit');
    if (typeof input.title !== 'string' || !input.title.trim()) throw new BadRequestException('title is required');
    if (input.docId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.docId)) throw new BadRequestException('invalid document id');
    // Detect truncation rather than silently publishing an incomplete document.
    const chunks = chunkText(input.text, MAX_CHUNKS_PER_DOC + 1);
    if (!chunks.length || chunks.length > MAX_CHUNKS_PER_DOC) throw new BadRequestException(`document exceeds ${MAX_CHUNKS_PER_DOC} chunks; split it before indexing`);
    const where = { id: input.docId, tenantId: input.tenantId };
    const assertOwner = (doc: { tenantId: string; userId: string | null; source: string | null; uri: string | null }) => {
      if (doc.tenantId !== input.tenantId || doc.userId !== (input.userId ?? null)) throw new NotFoundException();
      if (doc.source !== (input.source ?? 'pasted') || doc.uri !== (input.uri ?? null)) throw new ConflictException('document id belongs to a different ingestion source');
    };
    let docId: string | undefined;
    try {
      let doc = input.docId ? await abortable(() => this.prisma.knowledgeDoc.findFirst({ where }), input.signal) : null;
      input.signal?.throwIfAborted();
      if (!doc) {
        try {
          // Await creation even after cancellation so a late-created row can be finalized.
          doc = await this.prisma.knowledgeDoc.create({ data: { ...(input.docId ? { id: input.docId } : {}),
            tenantId: input.tenantId, userId: input.userId ?? null, title: input.title.trim().slice(0, 200),
            source: input.source ?? 'pasted', uri: input.uri ?? null, mimeType: input.mimeType ?? null,
            tags: input.tags ?? [], status: 'pending' } });
        } catch (error) {
          if (!input.docId || (error as { code?: string })?.code !== 'P2002') throw error;
          doc = await this.prisma.knowledgeDoc.findFirst({ where });
          if (!doc) throw new NotFoundException();
        }
      }
      assertOwner(doc);
      docId = doc.id;
      input.signal?.throwIfAborted();
      if (doc.status === 'ready') return { docId, chunkCount: doc.chunkCount };
      const scope = { id: docId, tenantId: input.tenantId };
      await this.prisma.knowledgeDoc.updateMany({ where: { ...scope, status: { not: 'ready' } }, data: { status: 'pending' } });
      input.signal?.throwIfAborted();
      const vectors = await abortable(() => this.embedding.embedBatch(chunks.map((c) => c.text), input.signal), input.signal);
      input.signal?.throwIfAborted();
      if (!Array.isArray(vectors) || vectors.length !== chunks.length || vectors.some((v) => !Array.isArray(v) || v.length !== this.embedding.dimensions || v.some((n) => !Number.isFinite(n)) || !v.some((n) => n !== 0))) {
        throw new Error('embedding provider returned invalid or incompatible vectors');
      }
      return await this.prisma.$transaction(async (tx) => {
        input.signal?.throwIfAborted();
        // Conditional UPDATE acquires the document row lock. A concurrent retry
        // waits, then rechecks status after the winning transaction commits.
        const claim = await tx.knowledgeDoc.updateMany({ where: { ...scope, status: { not: 'ready' } }, data: { status: 'pending' } });
        const current = await tx.knowledgeDoc.findFirst({ where: scope });
        if (!current) throw new NotFoundException();
        assertOwner(current);
        if (current.status === 'ready') return { docId: docId!, chunkCount: current.chunkCount };
        if (claim.count !== 1) throw new ConflictException('document is not available for indexing');
        input.signal?.throwIfAborted();
        await tx.knowledgeChunk.deleteMany({ where: { docId, tenantId: input.tenantId } });
        await tx.knowledgeChunk.createMany({ data: chunks.map((c, i) => ({ docId: docId!, tenantId: input.tenantId,
          ordinal: c.ordinal, text: c.text, embedding: vectors[i], textEmbedding: vectors[i] })) });
        input.signal?.throwIfAborted();
        await tx.knowledgeDoc.updateMany({ where: scope, data: { status: 'ready', chunkCount: chunks.length } });
        return { docId: docId!, chunkCount: chunks.length };
      });
    } catch (error) {
      if (docId) {
        try {
          // Never overwrite a successful concurrent retry or another tenant's row.
          await this.prisma.knowledgeDoc.updateMany({ where: { id: docId, tenantId: input.tenantId, status: { not: 'ready' } }, data: { status: 'failed', chunkCount: 0 } });
        } catch { this.logger.error('Unable to persist failed knowledge indexing status'); }
      }
      throw error;
    }
  }

  /**
   * 用 query 文本检索 top-K chunks。
   *   - 默认：embed(query) → cosine vs chunks
   *   - HyDE: 传 hydeAnswer (假想答案)，embed 那个去检索 —— 通常召回质量比直接 query 好 ~30%
   *   - tags 过滤：只在带特定 tag 的 doc 里查
   */
  async hasIndexedContent(tenantId: string, tags?: string[], signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    validateKnowledgeTags(tags);
    const row = await abortable(() => this.prisma.knowledgeChunk.findFirst({
      where: this.indexedContentWhere(tenantId, tags),
      select: { id: true },
    }), signal);
    signal?.throwIfAborted();
    return !!row;
  }

  private indexedContentWhere(tenantId: string, tags?: string[]) {
    return {
      tenantId,
      doc: { tenantId, status: 'ready', ...(tags?.length ? { tags: { hasSome: tags } } : {}) },
    };
  }

  async retrieve(input: RetrievalExecutionContext & {
    query: string;
    hydeAnswer?: string;
    tags?: string[];
    topK?: number;
    floor?: number;
  }): Promise<RetrieveResult[]> {
    input.signal?.throwIfAborted();
    validateRetrievalQuery(input.query);
    validateKnowledgeTags(input.tags);
    const topK = Math.min(input.topK ?? 5, 20);
    const floor = input.floor ?? 0.05;
    const queryText = input.hydeAnswer ?? input.query;
    const qVec = await abortable(() => this.embedding.embed(queryText, input.signal), input.signal);
    input.signal?.throwIfAborted();

    // 拉 candidates: 同 tenant + 可选 tag 过滤
    const where = this.indexedContentWhere(input.tenantId, input.tags);
    const candidates = await abortable(() => this.prisma.knowledgeChunk.findMany({
      where,
      include: { doc: { select: { title: true, tags: true } } },
      take: 1000, // 在前 1000 个 chunks 里算 cosine（生产 pgvector 用 <-> 索引）
    }), input.signal);
    input.signal?.throwIfAborted();

    const scored = candidates
      .map((c) => ({
        chunkId: c.id,
        docId: c.docId,
        docTitle: c.doc.title,
        text: c.text,
        ordinal: c.ordinal,
        tags: c.doc.tags,
        score:
          c.embedding && c.embedding.length === qVec.length
            ? this.embedding.cosineSimilarity(qVec, c.embedding)
            : 0,
      }))
      .filter((c) => c.score > floor)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    // 异步: 更新被召回过的 chunks 的 totalRetrievals（用于学习 reranker 信号）
    if (scored.length > 0) {
      const ids = scored.map((s) => s.chunkId);
      this.prisma.knowledgeChunk
        .updateMany({ where: { id: { in: ids } }, data: { totalRetrievals: { increment: 1 } } })
        .catch(() => {});
    }

    return scored;
  }

  /** 标记某次检索里 LLM 实际用到的 chunks（reranker 训练信号） */
  async markRelevant(chunkIds: string[]): Promise<void> {
    if (chunkIds.length === 0) return;
    await this.prisma.knowledgeChunk
      .updateMany({ where: { id: { in: chunkIds } }, data: { relevantHits: { increment: 1 } } })
      .catch(() => {});
  }

  async listDocs(tenantId: string) {
    return this.prisma.knowledgeDoc.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async deleteDoc(tenantId: string, docId: string) {
    const doc = await this.prisma.knowledgeDoc.findUnique({ where: { id: docId } });
    if (!doc) throw new NotFoundException();
    if (doc.tenantId !== tenantId) throw new NotFoundException();
    await this.prisma.knowledgeDoc.delete({ where: { id: docId } });
    return { deleted: true };
  }
}

/**
 * 切块: 按段落+句子两层兜底，目标 ~400 字 + 50 overlap。
 *
 * 顺序:
 *   1. 双换行切大块（段落）
 *   2. 段落 > 400: 句子切（句号/问号/感叹号 + 中文标点）
 *   3. 仍 > 400: 硬切（极端情况）
 *   4. 相邻块加 OVERLAP（防"答案恰好在边界"）
 */
export function chunkText(raw: string, limit = MAX_CHUNKS_PER_DOC): Array<{ ordinal: number; text: string }> {
  const text = raw.trim();
  if (text.length === 0) return [];

  // 段落切
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const blocks: string[] = [];
  for (const p of paragraphs) {
    if (p.length <= CHUNK_TARGET_CHARS) {
      blocks.push(p);
    } else {
      // 句子切
      const sentences = p.split(/(?<=[.。!!??])\s+/).map((s) => s.trim()).filter(Boolean);
      let buf = '';
      for (const s of sentences) {
        if ((buf + s).length > CHUNK_TARGET_CHARS && buf.length > 0) {
          blocks.push(buf);
          buf = s;
        } else {
          buf = buf ? buf + ' ' + s : s;
        }
      }
      if (buf) blocks.push(buf);
    }
  }

  // 还有超长的（无标点的纯文本/代码）硬切
  const fine: string[] = [];
  for (const b of blocks) {
    if (b.length <= CHUNK_TARGET_CHARS) {
      fine.push(b);
    } else {
      for (let i = 0; i < b.length; i += CHUNK_TARGET_CHARS) {
        fine.push(b.slice(i, i + CHUNK_TARGET_CHARS));
      }
    }
  }

  // 加 overlap: 当前 chunk 末尾接到下一 chunk 前 50 字
  const withOverlap: string[] = [];
  for (let i = 0; i < fine.length; i++) {
    const prev = i > 0 ? fine[i - 1].slice(-CHUNK_OVERLAP_CHARS) : '';
    withOverlap.push(prev ? prev + ' … ' + fine[i] : fine[i]);
  }
  return withOverlap
    .slice(0, limit)
    .map((text, ordinal) => ({ ordinal, text }));
}
