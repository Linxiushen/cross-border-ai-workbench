import { Injectable, Logger, Optional, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { EmbeddingService } from '../embedding/embedding.service';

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
   * 把一段文本切块并入库为新 KnowledgeDoc。
   * 同 tenantId + title 不去重 —— 由上层避免重复上传。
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
  }): Promise<{ docId: string; chunkCount: number }> {
    if (!input.text || input.text.length < 20) {
      throw new BadRequestException('text too short');
    }
    const doc = await this.prisma.knowledgeDoc.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId ?? null,
        title: input.title.slice(0, 200),
        source: input.source ?? 'pasted',
        uri: input.uri ?? null,
        mimeType: input.mimeType ?? null,
        tags: input.tags ?? [],
        status: 'pending',
      },
    });

    const chunks = chunkText(input.text);
    if (chunks.length === 0) {
      await this.prisma.knowledgeDoc.update({
        where: { id: doc.id },
        data: { status: 'failed', chunkCount: 0 },
      });
      return { docId: doc.id, chunkCount: 0 };
    }

    // Embed in batches (EmbeddingService 单次性 batch 处理；mock provider 也是 O(n) 但快)
    const texts = chunks.map((c) => c.text);
    const vectors = await this.embedding.embedBatch(texts);

    await this.prisma.knowledgeChunk.createMany({
      data: chunks.map((c, i) => ({
        docId: doc.id,
        tenantId: input.tenantId,
        ordinal: c.ordinal,
        text: c.text,
        embedding: vectors[i] ?? [],
        textEmbedding: vectors[i] ?? [],
      })),
    });

    await this.prisma.knowledgeDoc.update({
      where: { id: doc.id },
      data: { status: 'ready', chunkCount: chunks.length },
    });

    return { docId: doc.id, chunkCount: chunks.length };
  }

  /**
   * 用 query 文本检索 top-K chunks。
   *   - 默认：embed(query) → cosine vs chunks
   *   - HyDE: 传 hydeAnswer (假想答案)，embed 那个去检索 —— 通常召回质量比直接 query 好 ~30%
   *   - tags 过滤：只在带特定 tag 的 doc 里查
   */
  async retrieve(input: {
    tenantId: string;
    query: string;
    hydeAnswer?: string;
    tags?: string[];
    topK?: number;
    floor?: number;
  }): Promise<RetrieveResult[]> {
    const topK = Math.min(input.topK ?? 5, 20);
    const floor = input.floor ?? 0.05;
    const queryText = input.hydeAnswer ?? input.query;
    const qVec = await this.embedding.embed(queryText);

    // 拉 candidates: 同 tenant + 可选 tag 过滤
    const where: any = { tenantId: input.tenantId };
    if (input.tags && input.tags.length > 0) {
      where.doc = { tags: { hasSome: input.tags } };
    }
    const candidates = await this.prisma.knowledgeChunk.findMany({
      where,
      include: { doc: { select: { title: true, tags: true } } },
      take: 1000, // 在前 1000 个 chunks 里算 cosine（生产 pgvector 用 <-> 索引）
    });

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
export function chunkText(raw: string): Array<{ ordinal: number; text: string }> {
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
    .slice(0, MAX_CHUNKS_PER_DOC)
    .map((text, ordinal) => ({ ordinal, text }));
}
