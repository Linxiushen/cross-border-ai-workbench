import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { MCPRegistry } from '../../../mcp/mcp.registry';
import { MCPToolDefinition } from '../../../mcp/mcp.types';
import { EmbeddingService } from '../../embedding/embedding.service';
import { FeatureFlagService } from '../../flag/feature-flag.service';
import { PrismaService } from '../../../common/prisma.service';
import { AlertService } from '../../alert/alert.service';

// 真·永远暴露的核心工具 —— 任何对话(画图/查实时/写代码…)都可能要用,
// 与 user 文本相关性无关,绝不剪枝。
const CORE_ALWAYS = new Set([
  'memory_save',
  'memory_recall',
  'scratchpad_write',
  'scratchpad_read',
  'spawn_subagent',
  // 联网搜索是基础能力：任何"当前/最新/真实数字"的问题都可能要用,
  // 不能因为它和当前 user 文本的 embedding 相似度低就被剪掉(否则 agent 会
  // 误以为自己不能联网 → 直接拒答实时问题)。
  'web_search',
]);

// 25 个专业跨境电商计算/分析工具 —— 之前无条件 ALWAYS_INCLUDE,导致每次 LLM call
// (哪怕用户只是"画张图"/"查股价")都白白多发 ~25 个 schema(~数千 input token)。
// 现在改为**意向门控**:仅当用户文本看起来像电商任务时才强制全量纳入;否则它们退回
// 走 embedding 相关性(真正相关的那一个仍会被 top-K 捞出来,不会"工具消失")。
const ECOMMERCE_TOOLS = new Set([
  'fba_profit_calculator',
  'breakeven_acos',
  'inventory_reorder_point',
  'pricing_strategy',
  'listing_quality_audit',
  'keyword_coverage_audit',
  'review_response_writer',
  'ppc_campaign_diagnosis',
  'landed_cost_estimator',
  'compliance_checklist',
  // 第二批专业工具
  'ppc_bid_calculator',
  'tacos_analyzer',
  'breakeven_units',
  'coupon_promo_roi',
  'fba_storage_fee_estimator',
  'profit_margin_waterfall',
  'dimensional_weight_calculator',
  'roi_payback_calculator',
  'bundle_pricing_calculator',
  'backend_search_terms_optimizer',
  'restricted_words_checker',
  'title_builder',
  'competitor_listing_teardown',
  'customer_persona_builder',
  'negative_keyword_recommender',
  // 第三批(进阶/战略级)
  'ab_test_planner',
  'ppc_dayparting_optimizer',
  'inventory_budget_allocator',
  'price_elasticity_simulator',
  'review_velocity_planner',
  'cashflow_runway_planner',
  'tacos_target_planner',
  'keyword_priority_matrix',
  'profit_first_repricer',
  'launch_runway_simulator',
]);

// 电商意向识别 —— **故意写得很宽**:宁可多纳入也不要漏(漏了 = 用户体验回退到"工具消失")。
// 命中任意一个词即视为电商任务 → 25 个专业工具全量纳入。中英 + 常见缩写全覆盖。
const ECOMMERCE_INTENT_RE = new RegExp(
  [
    // 平台/行业
    'amazon', '亚马逊', '跨境', '电商', '卖家', '店铺', 'listing', 'asin', 'bsr', 'fba', 'fbm',
    // 广告/PPC
    'ppc', 'acos', 'tacos', 'cpc', 'roas', '广告', '竞价', '出价', '点击', '曝光', 'campaign',
    // 利润/成本/费用
    '利润', '毛利', '净利', '成本', '费用', '关税', '头程', '物流', '运费', '客单', 'roi', '回本', '回款',
    // 选品/关键词/listing
    '选品', '竞品', '关键词', '关键字', '搜索词', '标题', '五点', '描述', '收录', 'keyword', 'title',
    // 库存/定价/促销
    '库存', '补货', '备货', '断货', '定价', '价格', '促销', '优惠', '折扣', 'coupon', 'deal', 'bundle', '捆绑',
    // 运营/合规/评价
    '退货', '评价', '评论', 'review', '差评', '合规', '认证', '受众', 'persona', '转化', '销量', '排名', '测算', '核算',
  ].join('|'),
  'i',
);
const TOP_K = 6;                  // 用户消息相关的 top 工具数（+ ALWAYS_INCLUDE）
const SIMILARITY_FLOOR = 0.15;    // 极低相关性强行排除（哪怕进了 top-K）
const TOOL_EMBED_CACHE_MS = 5 * 60_000;
const MAX_CACHED_TOOL_VECTORS = 2048;
// 硬上限：发给 LLM 的工具数在**任何路径**(含 cold-start/control/disabled/embed失败 等"返回全部"的回退)
// 都不得超过此值。否则工具总数逼近 Qwen 网关的 tool 数组上限(~100)会让整段对话直接空白。
const MAX_TOOLS_TO_LLM = 64;

interface ToolEmbedCacheRow {
  toolName: string;
  text: string;
  vector: number[];
  cachedAt: number;
}

/**
 * Dynamic Tool Pruning
 *
 * 问题: 13 个 tool 的 input_schema 总共 ~3000 input tokens，每个 LLM call 都重复发。
 * 而用户问"帮我画张产品图"时，inventory_forecast / ad_optimize 完全没用，Claude 反而可能
 * 因为看到 ad_optimize 而走神。
 *
 * 算法:
 *   1. 启动时 embed 每个 tool 的 `name + description` 一次（5min 内存缓存，挂掉就重算）
 *   2. user 来消息时 embed 用户文本
 *   3. cosine similarity 排序，取 top K + ALWAYS_INCLUDE 名单
 *   4. 把这个子集传给 Anthropic 的 messages.create(tools=...)
 *
 * 收益:
 *   - 输入 token 省 ~50%（13 → 6-7 tools 平均）
 *   - Claude tool selection 噪声减小，更准
 *   - prompt cache 命中率提高（同类问题 tool subset 稳定）
 *
 * 不剪枝的场景:
 *   - 第 step 0 之后（loop 中间已经在用工具了，硬切走可能让 Claude 找不到工具继续）
 *   - PRUNE_ENABLED env 为 false
 *   - 工具 ≤ 6 个时（剪不剪都一样）
 */
@Injectable()
export class ToolPrunerService implements OnModuleInit {
  private readonly logger = new Logger(ToolPrunerService.name);
  private toolVectors = new Map<string, ToolEmbedCacheRow>();
  private refreshingTools = new Map<string, Promise<void>>();
  private enabled = process.env.AGENT_TOOL_PRUNE !== 'false';
  private stats = {
    calls: 0,
    pruned: 0,
    fallbacks: 0,
    inputTokensSaved: 0,           // 累计省下的 input token 估算
    inputTokensWouldHaveBeen: 0,   // 不剪枝的话总共会发的 input token
  };
  // A/B 实验分组计数（control = 强制不剪枝 / pruned = 走剪枝路径）
  private abCounts = { control: 0, pruned: 0, no_flag: 0 };
  // 新用户被 cold-start 跳过剪枝的次数
  private coldStartSkips = 0;
  // 每个工具被排除的次数 —— 帮 admin 看哪些工具最少用
  private droppedCount = new Map<string, number>();
  private keptCount = new Map<string, number>();

  // Cold-start: 新用户前 N 个对话不剪枝 —— 让 LLM 看到完整 toolkit 帮 user 探索
  private readonly COLD_START_CONVERSATION_THRESHOLD = 3;
  // 缓存 user → conversationCount，过期 10min 重新读 DB
  private conversationCountCache = new Map<string, { count: number; cachedAt: number }>();
  private readonly CONV_COUNT_CACHE_MS = 10 * 60_000;

  // 未使用工具告警阈值: 该工具连续 N 次被剪掉 + 0 次保留 → 触发一次 alert
  private readonly UNUSED_ALERT_THRESHOLD = 100;
  private readonly ALERT_GRACE_DAYS = 7;
  // 已经告过警的工具（避免反复告）+ grace 状态
  //   alertedAt: 触发时间（ms）
  //   confirmed: true 表示 grace 过期仍无活动 → 真的不被用
  private alertedTools = new Map<string, { alertedAt: number; confirmed: boolean }>();

  constructor(
    @Optional() private readonly registry?: MCPRegistry,
    @Optional() private readonly embedding?: EmbeddingService,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly alerts?: AlertService,
  ) {}

  /**
   * 工具被真实调用时调一次 —— grace period 内有调用就撤销 alert。
   * runtime 在每个 tool_use 触发时调用。
   */
  notifyToolUsed(toolName: string): void {
    const alert = this.alertedTools.get(toolName);
    if (!alert) return;
    const graceMs = this.ALERT_GRACE_DAYS * 86400_000;
    if (Date.now() - alert.alertedAt > graceMs) {
      // grace 过期 → 不撤销，已经 confirmed 了
      return;
    }
    // grace 内有调用 → 撤销 alert + 重置 drop counter
    this.alertedTools.delete(toolName);
    this.droppedCount.delete(toolName);
    this.logger.log(`tool ${toolName} used within grace period — alert revoked`);
    this.alerts?.send({
      dedupeKey: `tool.unused.revoked:${toolName}`,
      severity: 'info',
      title: `Tool '${toolName}' alert 已撤销`,
      body: `该工具在 ${this.ALERT_GRACE_DAYS} 天 grace 期内被实际调用，撤销 "unused" 状态并重置统计。`,
      fields: { tool: toolName },
    });
  }

  /** Cron-friendly：扫一遍 alerted 列表，超过 grace 的标记 confirmed */
  promoteConfirmed(): { confirmed: number } {
    const graceMs = this.ALERT_GRACE_DAYS * 86400_000;
    let confirmed = 0;
    for (const [name, info] of this.alertedTools) {
      if (!info.confirmed && Date.now() - info.alertedAt > graceMs) {
        info.confirmed = true;
        confirmed++;
      }
    }
    return { confirmed };
  }

  /** 拿 user 历史对话数，10min 内存缓存 */
  private async getConversationCount(userId: string): Promise<number> {
    const cached = this.conversationCountCache.get(userId);
    if (cached && Date.now() - cached.cachedAt < this.CONV_COUNT_CACHE_MS) return cached.count;
    if (!this.prisma) return Infinity; // 没 prisma 时跳过 cold-start 检查
    const count = await this.prisma.conversation.count({ where: { userId } }).catch(() => Infinity);
    this.conversationCountCache.set(userId, { count, cachedAt: Date.now() });
    return count;
  }

  async onModuleInit() {
    // 启动后台预热 —— 不阻塞 boot
    setTimeout(() => this.warmTools().catch(() => {}), 100);
  }

  private async warmTools() {
    if (!this.registry || !this.embedding) return;
    const tools = this.registry.list();
    for (const t of tools) {
      try {
        await this.refreshOne(t);
      } catch (e: any) {
        this.logger.warn(`embed warm failed for ${t.name}: ${e.message}`);
      }
    }
    this.logger.log(`tool pruner: warmed ${this.toolVectors.size} tool vectors`);
  }

  /**
   * 公开入口：先按相关性/AB/cold-start 选出候选，再做**硬上限**裁剪。
   * 关键：cold-start / control / disabled / embed失败 等"返回全部"的回退路径也会被 capTools 兜住，
   * 避免工具总数超过 Qwen 网关 tool 数组上限导致整段对话空白(曾因第 ~100 个工具触发全站空白)。
   */
  async selectRelevant(
    userText: string,
    allTools: MCPToolDefinition[],
    subject?: { tenantId?: string; userId?: string },
  ): Promise<MCPToolDefinition[]> {
    const picked = await this.selectRelevantInner(userText, allTools, subject);
    return this.capTools(picked, userText);
  }

  /** 任何情况下发给 LLM 的工具数都 ≤ MAX_TOOLS_TO_LLM；优先保 核心/点名/(电商意向时)专业工具，其余按既有顺序填充。 */
  private capTools(tools: MCPToolDefinition[], userText: string): MCPToolDefinition[] {
    if (tools.length <= MAX_TOOLS_TO_LLM) return tools;
    const lc = (userText || '').toLowerCase();
    const must = new Set<string>(CORE_ALWAYS);
    for (const t of tools) {
      if (lc.includes(t.name.toLowerCase()) || lc.includes(t.name.replace(/_/g, ' '))) must.add(t.name);
    }
    if (ECOMMERCE_INTENT_RE.test(userText || '')) for (const n of ECOMMERCE_TOOLS) must.add(n);
    const result: MCPToolDefinition[] = [];
    const seen = new Set<string>();
    for (const t of tools) if (must.has(t.name) && !seen.has(t.name)) { result.push(t); seen.add(t.name); }
    for (const t of tools) {
      if (result.length >= MAX_TOOLS_TO_LLM) break;
      if (!seen.has(t.name)) { result.push(t); seen.add(t.name); }
    }
    this.logger.debug(`capTools: ${tools.length} → ${result.length} (cap ${MAX_TOOLS_TO_LLM})`);
    return result.slice(0, MAX_TOOLS_TO_LLM);
  }

  /**
   * 给定用户文本，返回应该暴露给 LLM 的 tool definition 子集。
   * 若 disabled / 不可用 / 工具数太少 / Feature flag 把用户分到 control 组 → 返回全部（透明降级，再由 capTools 兜上限）。
   *
   * A/B 实验: subject 传进来时会读 feature flag 'tool_pruning_ab'（variants: control, pruned），
   * control 组始终返回全部工具 = 用户对照组；pruned 组走正常剪枝。
   * 配合 model_usage + AttributionEvent 可衡量 pruning 对真实用户成本/质量的影响。
   */
  private async selectRelevantInner(
    userText: string,
    allTools: MCPToolDefinition[],
    subject?: { tenantId?: string; userId?: string },
  ): Promise<MCPToolDefinition[]> {
    this.stats.calls++;
    if (!this.enabled || !this.embedding || allTools.length <= TOP_K + 2) {
      this.stats.fallbacks++;
      return allTools;
    }
    // ─── Cold-start: 新用户前 N 个对话不剪枝
    // 哲学: 新用户应该被 LLM 暴露到完整 toolkit，否则可能一开始就被剪掉关键能力，
    // 导致用户觉得"agent 啥都干不了"。等用户聊过几次再启用剪枝。
    if (subject?.userId) {
      const convCount = await this.getConversationCount(subject.userId);
      if (convCount < this.COLD_START_CONVERSATION_THRESHOLD) {
        this.coldStartSkips++;
        this.stats.fallbacks++;
        return allTools;
      }
    }
    // A/B 控制
    if (this.flags && subject) {
      const verdict = await this.flags.evaluate('tool_pruning_ab', subject).catch(() => null);
      if (!verdict || !verdict.enabled) {
        this.abCounts.no_flag++;
      } else if (verdict.variant === 'control') {
        this.abCounts.control++;
        this.stats.fallbacks++;
        return allTools;
      } else {
        this.abCounts.pruned++;
      }
    } else {
      this.abCounts.no_flag++;
    }
    // Query and cold tool vectors are independent. Await both before ranking so
    // new tools retain their first-turn eligibility without adding serial waits.
    const staleTools = allTools.filter((t) => {
      const c = this.toolVectors.get(this.toolText(t));
      return !c || Date.now() - c.cachedAt >= TOOL_EMBED_CACHE_MS;
    });
    let queryVec: number[];
    try {
      [queryVec] = await Promise.all([
        this.embedding.embed(userText.slice(0, 2000)),
        Promise.all(staleTools.map((t) => this.refreshOne(t).catch(() => {}))),
      ]);
    } catch (e: any) {
      this.logger.warn(`embed query failed, falling back to all: ${e.message}`);
      this.stats.fallbacks++;
      return allTools;
    }

    // 用户在消息里**点名**的工具(如 "用 fba_profit_calculator …")强制纳入，不受相关性影响。
    const lcQuery = userText.toLowerCase();
    const namedTools = new Set(
      allTools
        .filter((t) => lcQuery.includes(t.name.toLowerCase()) || lcQuery.includes(t.name.replace(/_/g, ' ')))
        .map((t) => t.name),
    );

    // 本次请求"强制纳入"名单 = 核心工具 ⊕(电商意向时)25 个专业工具。
    // 非电商任务(画图/查股价/写代码)不再无条件背上 25 个专业 schema —— 直接省掉这部分 input token;
    // 真正相关的专业工具仍可通过下面的 embedding top-K 被捞回,不会"工具消失"。
    const ecommerceIntent = ECOMMERCE_INTENT_RE.test(userText);
    const activeAlways = new Set(CORE_ALWAYS);
    if (ecommerceIntent) for (const n of ECOMMERCE_TOOLS) activeAlways.add(n);

    const scored = allTools.map((t) => {
      const cached = this.toolVectors.get(this.toolText(t));
      const vec = cached?.vector ?? null;
      const score = vec ? this.embedding!.cosineSimilarity(queryVec, vec) : -1;
      return { tool: t, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const topRelevant = scored
      .filter((s) => s.score >= SIMILARITY_FLOOR || activeAlways.has(s.tool.name) || namedTools.has(s.tool.name))
      .slice(0, TOP_K + namedTools.size)
      .map((s) => s.tool);

    // 合并 ALWAYS_INCLUDE
    const result: MCPToolDefinition[] = [];
    const seen = new Set<string>();
    for (const t of topRelevant) {
      result.push(t);
      seen.add(t.name);
    }
    for (const t of allTools) {
      if ((activeAlways.has(t.name) || namedTools.has(t.name)) && !seen.has(t.name)) {
        result.push(t);
        seen.add(t.name);
      }
    }

    if (result.length < allTools.length) {
      this.stats.pruned++;
      const keptNames = new Set(result.map((t) => t.name));
      for (const t of allTools) {
        if (keptNames.has(t.name)) {
          this.keptCount.set(t.name, (this.keptCount.get(t.name) ?? 0) + 1);
        } else {
          const dropped = (this.droppedCount.get(t.name) ?? 0) + 1;
          this.droppedCount.set(t.name, dropped);
          // 告警: 该工具连续 100 次都被剪 + 从来没保留过 → 强烈信号该下线
          if (
            dropped >= this.UNUSED_ALERT_THRESHOLD &&
            (this.keptCount.get(t.name) ?? 0) === 0 &&
            !this.alertedTools.has(t.name)
          ) {
            this.alertedTools.set(t.name, { alertedAt: Date.now(), confirmed: false });
            this.alerts?.send({
              dedupeKey: `tool.unused:${t.name}`,
              severity: 'info',
              title: `Tool '${t.name}' 似乎已不被使用`,
              body:
                `过去 ${dropped} 次 LLM 调用里，pruner 都把这个工具剪掉，且从未保留过。\n` +
                `进入 ${this.ALERT_GRACE_DAYS} 天观察期 —— 期间用户实际调用 ≥1 次会自动撤销 alert + 重置计数。\n` +
                `${this.ALERT_GRACE_DAYS} 天后仍无活动则确认 "unused" 状态，建议下线。`,
              fields: {
                tool: t.name,
                droppedCount: String(dropped),
                keptCount: String(this.keptCount.get(t.name) ?? 0),
                threshold: String(this.UNUSED_ALERT_THRESHOLD),
                graceDays: String(this.ALERT_GRACE_DAYS),
              },
            });
          }
        }
      }
      // 估算 token 节省: 每个 tool 的 (name + description + input_schema JSON) 大约的 token 数
      const tokenSize = (t: MCPToolDefinition) =>
        Math.ceil(((t.description?.length ?? 0) + JSON.stringify(t.input_schema).length) / 4);
      const wouldHaveBeen = allTools.reduce((s, t) => s + tokenSize(t), 0);
      const actual = result.reduce((s, t) => s + tokenSize(t), 0);
      this.stats.inputTokensSaved += wouldHaveBeen - actual;
      this.stats.inputTokensWouldHaveBeen += wouldHaveBeen;
      this.logger.debug(
        `pruned tools: ${allTools.length} → ${result.length} (kept: ${result.map((t) => t.name).join(', ')})`,
      );
    } else {
      // 不剪枝时也记 keep 计数（保持比例正确）
      for (const t of allTools) this.keptCount.set(t.name, (this.keptCount.get(t.name) ?? 0) + 1);
    }
    return result;
  }

  private toolText(def: MCPToolDefinition): string {
    return `${def.name}: ${def.description.slice(0, 400)}`;
  }

  private refreshOne(def: MCPToolDefinition): Promise<void> {
    if (!this.embedding) return Promise.resolve();
    const text = this.toolText(def);
    // Coalesce by content, never name alone: different tenants may expose the
    // same tool name with different definitions. Do not cache failed refreshes.
    const pending = this.refreshingTools.get(text);
    if (pending) return pending;
    const refresh = this.embedding.embed(text).then((vector) => {
      this.toolVectors.delete(text);
      this.toolVectors.set(text, { toolName: def.name, text, vector, cachedAt: Date.now() });
      while (this.toolVectors.size > MAX_CACHED_TOOL_VECTORS) this.toolVectors.delete(this.toolVectors.keys().next().value!);
    }).finally(() => { this.refreshingTools.delete(text); });
    this.refreshingTools.set(text, refresh);
    return refresh;
  }

  getStats() {
    // 按工具名展开 keep/drop 计数
    const allNames = new Set([...this.keptCount.keys(), ...this.droppedCount.keys()]);
    const byTool = Array.from(allNames).map((name) => {
      const kept = this.keptCount.get(name) ?? 0;
      const dropped = this.droppedCount.get(name) ?? 0;
      const total = kept + dropped;
      return {
        name,
        kept,
        dropped,
        dropRate: total > 0 ? +(dropped / total).toFixed(3) : 0,
      };
    }).sort((a, b) => b.dropRate - a.dropRate);

    const savedPct = this.stats.inputTokensWouldHaveBeen > 0
      ? +(this.stats.inputTokensSaved / this.stats.inputTokensWouldHaveBeen * 100).toFixed(1)
      : 0;

    return {
      enabled: this.enabled,
      cachedTools: this.toolVectors.size,
      ...this.stats,
      savedPct,
      byTool,
      ab: { ...this.abCounts },
      coldStart: {
        threshold: this.COLD_START_CONVERSATION_THRESHOLD,
        skips: this.coldStartSkips,
      },
      unusedAlerts: {
        threshold: this.UNUSED_ALERT_THRESHOLD,
        graceDays: this.ALERT_GRACE_DAYS,
        tools: Array.from(this.alertedTools.entries()).map(([name, info]) => {
          const ageMs = Date.now() - info.alertedAt;
          const graceMs = this.ALERT_GRACE_DAYS * 86400_000;
          return {
            name,
            alertedAt: new Date(info.alertedAt).toISOString(),
            ageHours: Math.round(ageMs / 3600_000),
            graceRemainingHours: Math.max(0, Math.round((graceMs - ageMs) / 3600_000)),
            status: ageMs > graceMs ? ('confirmed_unused' as const) : ('in_grace' as const),
          };
        }),
      },
    };
  }
}
