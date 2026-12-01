import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { PrismaService } from '../../common/prisma.service';
import { EmbeddingService } from '../../modules/embedding/embedding.service';
import { abortable } from '../../common/abortable';

const CATEGORIES = ['preference', 'brand', 'market', 'product', 'template', 'fact', 'other'] as const;

@Injectable()
export class MemorySaveTool implements MCPTool {
  constructor(
    private readonly prisma: PrismaService,
    private readonly embed: EmbeddingService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'memory_save',
    description:
      '保存一条跨对话长期记忆（用户偏好、品牌名、主要市场、风格喜好等）。同 key 会覆盖。当用户提到自己的品牌/市场/偏好时主动调用。会自动 embed 用于后续语义搜索。',
    avgDurationSec: 0.1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '唯一标识 (e.g. "brand_name", "main_market")' },
        value: { type: 'string', description: '存储的值' },
        category: { type: 'string', enum: CATEGORIES as unknown as string[] },
      },
      required: ['key', 'value'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    ctx.signal?.throwIfAborted();
    const cat = (CATEGORIES as readonly string[]).includes(input.category) ? input.category : 'other';
    const embeddingText = `${input.key}: ${input.value}`;
    const embedding = await abortable(() => this.embed.embed(embeddingText, ctx.signal), ctx.signal);
    ctx.signal?.throwIfAborted();
    await ctx.assertRunActive?.();
    ctx.signal?.throwIfAborted();
    const row = await this.prisma.userMemory.upsert({
      where: { tenantId_userId_key: { tenantId: ctx.tenantId, userId: ctx.userId, key: input.key } },
      create: { tenantId: ctx.tenantId, userId: ctx.userId, key: input.key, value: input.value, category: cat as any, embedding },
      update: { value: input.value, category: cat as any, embedding },
    });
    return {
      output: { saved: true, key: row.key, category: row.category, embedded: true },
      artifacts: [{ kind: 'text' as const, text: `记住了：${row.key} = ${row.value}` }],
      creditsCharged: 1,
    };
  }
}

@Injectable()
export class MemoryRecallTool implements MCPTool {
  constructor(
    private readonly prisma: PrismaService,
    private readonly embed: EmbeddingService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'memory_recall',
    description:
      '从长期记忆里查询。三种模式: (1) key 精确匹配; (2) category 列出该类全部; (3) search 相似度搜索（当前用 hash 词袋 mock embedding 的余弦相似度，本质是 token/字面重叠近似，非真正语义；可与 category 组合做类目内搜索）。相似度分数为 estimated 估算值。',
    avgDurationSec: 0.1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        category: { type: 'string', enum: CATEGORIES as unknown as string[] },
        search: { type: 'string', description: '语义搜索文本' },
        top_k: { type: 'integer', minimum: 1, maximum: 20, description: '语义搜索返回数量，默认 5' },
      },
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    ctx.signal?.throwIfAborted();
    // 模式 1+2: key / category。仅当未提供 search 时走精确/列表模式，
    // 否则（即使同时给了 category/key）走语义搜索，并用 category 过滤候选。
    if (!input.search) {
      const where: any = { tenantId: ctx.tenantId, userId: ctx.userId };
      if (input.key) where.key = input.key;
      if (input.category) where.category = input.category;
      const rows = await abortable(() => this.prisma.userMemory.findMany({ where, take: 50, orderBy: { updatedAt: 'desc' } }), ctx.signal);
      ctx.signal?.throwIfAborted();
      return {
        output: { mode: 'exact', count: rows.length, items: rows.map((r) => ({ key: r.key, value: r.value, category: r.category })) },
        artifacts: [
          {
            kind: 'text' as const,
            text: rows.length
              ? rows.map((r) => `[${r.category}] ${r.key}: ${r.value}`).join('\n')
              : '（无记录）',
          },
        ],
        creditsCharged: 1,
      };
    }

    // 模式 3: semantic search（可选按 category 过滤候选）
    const qVec = await abortable(() => this.embed.embed(input.search, ctx.signal), ctx.signal);
    ctx.signal?.throwIfAborted();
    const candidateWhere: any = { tenantId: ctx.tenantId, userId: ctx.userId };
    if (input.category) candidateWhere.category = input.category;
    const candidates = await abortable(() => this.prisma.userMemory.findMany({
      where: candidateWhere,
      select: { id: true, key: true, value: true, category: true, embedding: true },
      take: 500, // 在前 500 条里跑相似度（生产用 pgvector index）
    }), ctx.signal);
    ctx.signal?.throwIfAborted();
    const topK = Math.min(input.top_k ?? 5, 20);

    const ranked = candidates
      .map((c) => ({
        key: c.key,
        value: c.value,
        category: c.category,
        score: c.embedding && c.embedding.length === qVec.length
          ? this.embed.cosineSimilarity(qVec, c.embedding)
          : 0,
      }))
      .filter((c) => c.score > 0.05) // threshold
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    return {
      output: {
        mode: 'semantic',
        query: input.search,
        count: ranked.length,
        items: ranked.map((r) => ({ ...r, score: +r.score.toFixed(3) })),
      },
      artifacts: [
        {
          kind: 'text' as const,
          text: ranked.length
            ? ranked.map((r) => `[${r.category}] ${r.key}: ${r.value}  (similarity ${r.score.toFixed(2)})`).join('\n')
            : `（无相关记忆，相似度阈值 0.05）`,
        },
      ],
      // 当前唯一接入的 embedding provider 是 MockEmbeddingProvider (mock-bow-256)：
      // 基于 FNV-1a hash 的词袋向量，相似度本质是 token/字面重叠，而非真正语义。
      // 因此分数标记为 estimated（低置信），避免被默认当作 real 数据缓存/复述。
      provenance: {
        source: 'estimated',
        confidence: 0.3,
        note:
          'similarity from hash bag-of-words mock embedding (mock-bow-256) — token/lexical overlap, NOT true semantic similarity. Switch EMBEDDING_PROVIDER to a real model (bge-small / openai-text-embedding-3-small / voyage) for genuine semantic recall.',
      },
      creditsCharged: 2,
    };
  }
}
