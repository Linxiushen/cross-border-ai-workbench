import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import { MCPRegistry } from '../../../mcp/mcp.registry';

const START_SENTINEL = '__START__';
const HINT_THRESHOLD_COUNT = 3;   // 出现 ≥3 次的链才会进 hint（避免噪声）
const HINT_TOP_K = 3;             // 每个 prev 最多取 top 3

/**
 * ToolChainService —— 观测 + 提示工具调用链。
 *
 * 双轨数据源:
 *   1. 静态 def.likelyFollowedBy: tool 设计者声明的"通常下一步"
 *   2. 动态 tool_chain_stats: 真实观测到的 (prev_tool → next_tool) Markov 链
 *
 * runtime 在每个 LLM turn 前用 buildHint() 拿到提示文本，注入 system prompt。
 * Claude 看到 "Recently after `product_research`, the agent typically called: review_summary(12x), keyword_mining(8x)"
 * 就能更早决定下一步，少绕弯路。
 *
 * 写入路径: recordTransition(prev, next) —— 每次 tool_use 触发时调一次（fire-and-forget）。
 */
@Injectable()
export class ToolChainService {
  private readonly logger = new Logger(ToolChainService.name);
  // 内存 LRU 缓存 hint —— 每个对话 turn 前查一次表会成本太高
  private hintCache = new Map<string, { hint: string; expiresAt: number }>();
  private readonly HINT_CACHE_MS = 5 * 60_000;

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly registry?: MCPRegistry,
  ) {}

  /** 记录一次 prev → next 转移（prev 可空 = 对话第一个工具） */
  recordTransition(prevTool: string | null, nextTool: string): void {
    if (!this.prisma) return;
    const prev = prevTool ?? START_SENTINEL;
    this.prisma
      .$executeRaw`
      INSERT INTO tool_chain_stats (prev_tool, next_tool, count, last_seen_at)
      VALUES (${prev}, ${nextTool}, 1, NOW())
      ON CONFLICT (prev_tool, next_tool) DO UPDATE
        SET count = tool_chain_stats.count + 1,
            last_seen_at = NOW()
    `.catch((e) => this.logger.warn(`recordTransition failed: ${e.message}`));
  }

  /**
   * 构建 system prompt 提示文本。
   *   usedTools = 当前对话已用过的工具（runtime 累计的 usedTools list）
   *
   * 优先级:
   *   - 已用工具非空: 取最后一个工具的 likelyFollowedBy + 观测 top K
   *   - 已用空: 取观测里 __START__ 后最常见的 top K
   *
   * 返回空字符串则不添加 hint。
   */
  async buildHint(usedTools: string[]): Promise<string> {
    const lastTool = usedTools.length > 0 ? usedTools[usedTools.length - 1] : null;
    const cacheKey = lastTool ?? '__init__';
    const cached = this.hintCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.hint;

    const hint = await this.assembleHint(lastTool);
    this.hintCache.set(cacheKey, { hint, expiresAt: Date.now() + this.HINT_CACHE_MS });
    return hint;
  }

  private async assembleHint(lastTool: string | null): Promise<string> {
    if (!this.prisma) return '';
    // 静态 hint
    const declared: string[] = [];
    if (lastTool && this.registry) {
      try {
        const def = this.registry.get(lastTool).definition;
        declared.push(...(def.likelyFollowedBy ?? []));
      } catch { /* unknown tool */ }
    }
    // 观测 hint
    const prev = lastTool ?? START_SENTINEL;
    const rows = await this.prisma.toolChainStat.findMany({
      where: { prevTool: prev, count: { gte: HINT_THRESHOLD_COUNT } },
      orderBy: { count: 'desc' },
      take: HINT_TOP_K,
    }).catch(() => []);

    const observed = rows.map((r) => `${r.nextTool}(${r.count}×)`);
    if (declared.length === 0 && observed.length === 0) return '';

    const parts: string[] = [];
    if (lastTool) {
      parts.push(`After calling \`${lastTool}\`, the user typically next wants:`);
    } else {
      parts.push('Most common first tools in this kind of conversation:');
    }
    if (observed.length) parts.push(`  observed → ${observed.join(', ')}`);
    if (declared.length) parts.push(`  declared → ${declared.join(', ')}`);
    parts.push('(These are hints, not requirements — pick whatever fits the user request.)');
    return '\n\n[Tool chain hint]\n' + parts.join('\n');
  }

  /** Admin 报表：top 全局链 + 每个 tool 的最常见 next */
  async report(limit = 30) {
    if (!this.prisma) return [];
    return this.prisma.toolChainStat.findMany({
      orderBy: { count: 'desc' },
      take: Math.min(limit, 200),
    });
  }

  /** ops 改了规则想刷新 hint —— 清缓存 */
  invalidateHints() {
    this.hintCache.clear();
  }
}
