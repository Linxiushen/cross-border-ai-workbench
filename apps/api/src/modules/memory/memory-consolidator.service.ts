import { Injectable, Logger, Optional } from '@nestjs/common';
import { resolveModel } from '../../common/llm-model';
import Anthropic from '@anthropic-ai/sdk';
import { PrismaService } from '../../common/prisma.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { ModelRouterService } from '../router/model-router.service';

export interface ExtractedMemory {
  key: string;
  value: string;
  category: 'preference' | 'brand' | 'market' | 'product' | 'template' | 'fact' | 'other';
  confidence: number;
}

const CONSOLIDATION_LOOKBACK_HOURS = 24;
const MIN_MESSAGES = 6;            // 太少消息没必要 consolidate
const MAX_MESSAGES_PER_TENANT = 200;

const SYSTEM_PROMPT = `You are an automatic memory extractor for an AI agent. Read the recent conversation
turns of a single user and extract durable facts that the agent should remember across future
conversations.

Output ONLY one JSON object on one line, no prose:
{
  "memories": [
    { "key": "brand_name", "value": "Acme Corp", "category": "brand", "confidence": 0.9 }
  ]
}

Rules:
- ONLY extract things that will be useful in *future* conversations. Not temporary state.
- Categories: preference | brand | market | product | template | fact | other
- Each "key" should be a short snake_case identifier. Common keys:
  brand_name, main_market, target_audience, preferred_style, asin_<name>, sku_<name>.
- confidence 0.0–1.0; ≥0.7 means strong evidence (user said it multiple times or asserted clearly).
- Return at most 5 memories. Empty list is OK if nothing durable was discussed.
- DO NOT invent facts — only what's literally in the conversation.`;

/**
 * Memory consolidation —— 周期性扫最近对话，让 Haiku 抽取 durable facts 写到 user_memory。
 *
 * 哲学:
 *   - 用户不应该手动告诉 agent "记住我的品牌叫 X"
 *   - 在三次对话里用户都说过同一品牌 → agent 应该自动记住
 *   - 但要谨慎：不能 hallucinate，只 extract 明显出现的事实，置信度低就丢弃
 *
 * 触发:
 *   - Cron 每天凌晨一次 + on-demand `runForTenant()`
 *   - 一次只处理过去 24h 有活动的 tenant，避免扫全表
 *
 * 写入策略:
 *   - 已有同 key 的 memory 不覆盖（手动设的优先）
 *   - 新 memory 写入并 embed（接 EmbeddingService）—— 后续 memory_recall 可以语义搜
 *   - 置信度 < 0.7 跳过，避免噪音污染长期记忆
 *
 * 失败安全: 任何 LLM / DB 错误都 fail-open，不影响其他业务。
 */
@Injectable()
export class MemoryConsolidatorService {
  private readonly logger = new Logger(MemoryConsolidatorService.name);
  private readonly client: Anthropic | null;
  private stats = { runs: 0, tenantsProcessed: 0, memoriesAdded: 0, skippedDup: 0 };

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly embedding?: EmbeddingService,
    @Optional() private readonly router?: ModelRouterService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key }) : null;
  }

  /**
   * 跑全平台：拉过去 24h 有 conversation 活动的所有 tenant，逐个 consolidate。
   */
  async runAll(): Promise<{ tenantsProcessed: number; memoriesAdded: number }> {
    if (!this.prisma) return { tenantsProcessed: 0, memoriesAdded: 0 };
    this.stats.runs++;
    const since = new Date(Date.now() - CONSOLIDATION_LOOKBACK_HOURS * 3600_000);
    const tenants = await this.prisma.conversation.findMany({
      where: { lastMessageAt: { gte: since } },
      distinct: ['tenantId', 'userId'],
      select: { tenantId: true, userId: true },
      take: 500,
    });

    let added = 0;
    for (const t of tenants) {
      try {
        const r = await this.runForTenant(t.tenantId, t.userId, since);
        added += r.memoriesAdded;
      } catch (e: any) {
        this.logger.warn(`consolidate failed tenant=${t.tenantId}: ${e.message}`);
      }
    }
    return { tenantsProcessed: tenants.length, memoriesAdded: added };
  }

  // 上次提示该用户 consolidate 的时间（内存即可，过期 cron 触发新一轮）
  private lastSuggestedAt = new Map<string, number>();
  private readonly SUGGEST_COOLDOWN_MS = 60 * 60_000; // 1h

  /**
   * 自动时机判断：当 conversation 结束后调一次，决定是否该弹"自动记忆"提示。
   *
   * 规则:
   *   - 上次 suggest 距今 < 1h: skip（不烦用户）
   *   - 该 user 过去 24h 至少有 4 条 message: skip otherwise（信息太少没东西可提）
   *   - 满足 → 标记本次时间并返回 true
   *
   * 注意: 真正抽取 memory 是后续 dryRun 调用做的；这里仅负责"该不该提示"
   */
  async shouldSuggestNow(tenantId: string, userId: string): Promise<boolean> {
    if (!this.prisma || !this.client) return false;
    const key = `${tenantId}:${userId}`;
    const last = this.lastSuggestedAt.get(key) ?? 0;
    if (Date.now() - last < this.SUGGEST_COOLDOWN_MS) return false;

    const since = new Date(Date.now() - 24 * 3600_000);
    const recent = await this.prisma.conversation.findMany({
      where: { tenantId, userId, lastMessageAt: { gte: since } },
      select: { id: true },
      take: 20,
    });
    if (recent.length === 0) return false;
    const msgCount = await this.prisma.message.count({
      where: { conversationId: { in: recent.map((c) => c.id) }, createdAt: { gte: since } },
    });
    if (msgCount < MIN_MESSAGES) return false;
    this.lastSuggestedAt.set(key, Date.now());
    return true;
  }

  /**
   * Dry-run：只抽取候选 memory，不写库。前端可以让用户挑选哪些真的存。
   */
  async dryRunForTenant(tenantId: string, userId: string, since?: Date): Promise<{
    extracted: Array<ExtractedMemory & { alreadyExists: boolean }>;
  }> {
    const r = await this.runForTenant(tenantId, userId, since, { dryRun: true });
    return { extracted: r.extracted as any };
  }

  /**
   * 用户挑选了部分 memory 后调用 —— 把指定 keys 写入 user_memory。
   * 已有同 key 的仍然跳过（保留手动设的）。
   */
  async applyPicked(
    tenantId: string,
    userId: string,
    picks: ExtractedMemory[],
  ): Promise<{ added: number; skipped: number }> {
    if (!this.prisma) return { added: 0, skipped: 0 };
    let added = 0;
    let skipped = 0;
    for (const m of picks.slice(0, 20)) {
      const existing = await this.prisma.userMemory.findUnique({
        where: { tenantId_userId_key: { tenantId, userId, key: m.key } } as any,
      }).catch(() => null);
      if (existing) { skipped++; continue; }
      let embedding: number[] = [];
      try {
        if (this.embedding) embedding = await this.embedding.embed(`${m.key}: ${m.value}`);
      } catch { /* ignore */ }
      await this.prisma.userMemory
        .create({
          data: {
            tenantId,
            userId,
            key: m.key.slice(0, 64),
            value: m.value.slice(0, 500),
            category: (['preference', 'brand', 'market', 'product', 'template', 'fact', 'other'].includes(m.category) ? m.category : 'other') as any,
            embedding,
          },
        })
        .then(() => { added++; this.stats.memoriesAdded++; })
        .catch(() => { skipped++; });
    }
    return { added, skipped };
  }

  async runForTenant(
    tenantId: string,
    userId: string,
    since?: Date,
    opts: { dryRun?: boolean } = {},
  ): Promise<{ memoriesAdded: number; extracted: Array<ExtractedMemory & { alreadyExists?: boolean }> }> {
    if (!this.prisma || !this.client) return { memoriesAdded: 0, extracted: [] };
    const cutoff = since ?? new Date(Date.now() - CONSOLIDATION_LOOKBACK_HOURS * 3600_000);

    // 拉最近 messages（按对话聚合，限总条数防爆）
    const conversations = await this.prisma.conversation.findMany({
      where: { tenantId, userId, lastMessageAt: { gte: cutoff } },
      select: { id: true },
      orderBy: { lastMessageAt: 'desc' },
      take: 10,
    });
    if (conversations.length === 0) return { memoriesAdded: 0, extracted: [] };

    const messages = await this.prisma.message.findMany({
      where: { conversationId: { in: conversations.map((c) => c.id) } },
      orderBy: { createdAt: 'asc' },
      take: MAX_MESSAGES_PER_TENANT,
    });
    if (messages.length < MIN_MESSAGES) return { memoriesAdded: 0, extracted: [] };

    // 把 messages 渲染成简易脚本
    const transcript = messages
      .map((m) => {
        const c: any = m.content ?? {};
        const text = typeof c === 'string' ? c : (c.text ?? JSON.stringify(c).slice(0, 200));
        return `[${m.role}] ${String(text).slice(0, 300)}`;
      })
      .join('\n')
      .slice(0, 30000);

    const model = resolveModel('claude-haiku-4-5-20251001');
    const res = await this.client.messages.create({
      model,
      max_tokens: 600,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: `<transcript>\n${transcript}\n</transcript>` }],
    });
    const text = res.content.find((c) => c.type === 'text')?.text ?? '';
    const parsed = parseJsonLoose(text);
    this.router?.record({
      model,
      inputTokens: res.usage?.input_tokens ?? 0,
      outputTokens: res.usage?.output_tokens ?? 0,
      tenantId,
      userId,
      routerReason: 'memory_consolidator',
    });

    if (!parsed?.memories || !Array.isArray(parsed.memories)) {
      return { memoriesAdded: 0, extracted: [] };
    }

    const candidates: ExtractedMemory[] = parsed.memories
      .filter((m: any) => m?.key && m?.value && typeof m.confidence === 'number')
      .filter((m: any) => m.confidence >= 0.7)
      .slice(0, 5)
      .map((m: any) => ({
        key: String(m.key).slice(0, 64),
        value: String(m.value).slice(0, 500),
        category: ['preference', 'brand', 'market', 'product', 'template', 'fact', 'other'].includes(m.category)
          ? m.category
          : 'other',
        confidence: Math.min(1, Math.max(0, m.confidence)),
      }));

    // 拉黑名单一次性查 —— 命中的 key 直接跳过整条候选
    const blacklistedKeys = new Set(
      (await this.prisma.memoryBlacklist
        .findMany({ where: { tenantId, userId, key: { in: candidates.map((c) => c.key) } } })
        .catch(() => []))
        .map((r) => r.key),
    );
    const survivors = candidates.filter((m) => !blacklistedKeys.has(m.key));
    // 命中的 keys 每个 bump hitCount（产品信号：哪个 key 一直被 extractor 想存但用户拒绝）
    if (blacklistedKeys.size > 0) {
      this.prisma.memoryBlacklist
        .updateMany({
          where: { tenantId, userId, key: { in: Array.from(blacklistedKeys) } },
          data: { hitCount: { increment: 1 }, lastHitAt: new Date() },
        })
        .catch(() => { /* 不阻塞主流程 */ });
    }

    // 检查每条是否已存在，标注 alreadyExists（dry-run 时返给前端用）
    const annotated: Array<ExtractedMemory & { alreadyExists: boolean }> = [];
    for (const m of survivors) {
      const existing = await this.prisma.userMemory.findUnique({
        where: { tenantId_userId_key: { tenantId, userId, key: m.key } } as any,
      }).catch(() => null);
      annotated.push({ ...m, alreadyExists: !!existing });
    }

    if (opts.dryRun) {
      // dry-run 不写库，把候选返回给前端
      this.stats.tenantsProcessed++;
      return { memoriesAdded: 0, extracted: annotated };
    }

    let added = 0;
    for (const m of annotated) {
      if (m.alreadyExists) {
        this.stats.skippedDup++;
        continue;
      }
      let embedding: number[] = [];
      try {
        if (this.embedding) embedding = await this.embedding.embed(`${m.key}: ${m.value}`);
      } catch { /* ignore embed failure */ }

      await this.prisma.userMemory
        .create({
          data: {
            tenantId,
            userId,
            key: m.key,
            value: m.value,
            category: m.category as any,
            embedding,
          },
        })
        .then(() => {
          added++;
          this.stats.memoriesAdded++;
        })
        .catch((e) => this.logger.debug(`memory create failed: ${e.message}`));
    }

    this.stats.tenantsProcessed++;
    if (added > 0) {
      this.logger.log(`consolidated ${added} memories for tenant=${tenantId.slice(0, 8)}…`);
    }
    return { memoriesAdded: added, extracted: annotated };
  }

  getStats() {
    return { ...this.stats };
  }
}

function parseJsonLoose(text: string): any | null {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
