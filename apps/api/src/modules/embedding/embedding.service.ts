import { Injectable, Logger } from '@nestjs/common';
import { abortable } from '../../common/abortable';

export interface EmbeddingProvider {
  readonly name: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

const VEC_DIM = 256;

/**
 * MockEmbeddingProvider — 启发式 hash 嵌入
 *
 * 把每个 token 用 FNV-1a 散列到 0..DIM-1 桶里，构建词袋向量。
 * 然后 L2 归一化。
 *
 * 优点:
 *   - 0 依赖、毫秒级、确定性可重现
 *   - 同/近义词的 cosine 相似度有意义（共享 token → 共享桶）
 *
 * 缺点:
 *   - 不懂语义（"yoga mat" vs "瑜伽垫" 完全不同）
 *   - 真正生产用：替换为 bge-small / openai-text-embedding-3-small / voyage-3
 *
 * 当前仅注册此 provider；切换生产嵌入需要实现对应 provider 并配置维度/索引迁移。
 */
@Injectable()
export class MockEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'mock-bow-256';
  readonly dimensions = VEC_DIM;
  private readonly logger = new Logger(MockEmbeddingProvider.name);

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    signal?.throwIfAborted();
    return texts.map((t) => this.embedOne(t));
  }

  private embedOne(text: string): number[] {
    const vec = new Array(VEC_DIM).fill(0);
    // 中文按字 + 英文按词
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

    for (const tok of tokens) {
      // 多 hash 减少冲突（双重哈希）
      const h1 = this.fnv1a(tok) % VEC_DIM;
      const h2 = this.fnv1a('salt:' + tok) % VEC_DIM;
      vec[h1] += 1;
      vec[h2] += 0.5;
    }
    // 中文按 bigram 二次散列（提升中文检索质量）
    for (let i = 0; i < text.length - 1; i++) {
      const c = text.charCodeAt(i);
      if (c >= 0x4e00 && c <= 0x9fff) {
        const bigram = text.slice(i, i + 2);
        const h = this.fnv1a('cn:' + bigram) % VEC_DIM;
        vec[h] += 0.8;
      }
    }
    return this.l2normalize(vec);
  }

  private fnv1a(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  private l2normalize(v: number[]): number[] {
    let sum = 0;
    for (const x of v) sum += x * x;
    const norm = Math.sqrt(sum) || 1;
    return v.map((x) => x / norm);
  }
}

@Injectable()
export class EmbeddingService {
  private readonly provider: EmbeddingProvider;
  private readonly logger = new Logger(EmbeddingService.name);

  constructor(mock: MockEmbeddingProvider) {
    // 后续：根据 env EMBEDDING_PROVIDER 切换 OpenAI / Voyage / Cohere
    this.provider = mock;
    this.logger.log(`Embedding provider: ${this.provider.name} (${this.provider.dimensions}d)`);
  }

  embed(text: string, signal?: AbortSignal) {
    return this.embedBatch([text], signal).then((r) => r[0]);
  }

  embedBatch(texts: string[], signal?: AbortSignal) {
    return abortable(() => this.provider.embed(texts, signal), signal);
  }

  get dimensions() {
    return this.provider.dimensions;
  }

  /** 余弦相似度（假设两侧都已 L2 归一化）→ 直接点积 */
  cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot;
  }
}
