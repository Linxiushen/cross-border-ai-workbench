import { Injectable, Logger, Optional } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { randomUUID } from 'node:crypto';
import { MCPRegistry } from '../../../mcp/mcp.registry';
import { AgentEvent } from '../../../mcp/mcp.types';
import { AgentRuntime, AgentTurnRequest } from './agent-runtime.interface';
import { BillingService } from '../../billing/billing.service';

// Mock runtime has no real LLM token usage, but we still want dev environments
// to exercise the charging hook end-to-end (UI balance refresh, ledger row, etc).
// 1 credit ≈ ¥0.001 — cheap enough that a full smoke-test session is < ¥0.05.
const MOCK_CREDITS_PER_TURN = 1;
const MOCK_FEATURE_CODE = 'agent_call_mock';

const FILLER_WORDS = ['帮我', '请', '麻烦', '能否', '一下', '做一个', '做个', '一个', '生成', '帮忙', '想要', '我要', '我想', '需要', '想做'];
const PURPOSE_WORDS = ['品类', '类目', '产品', '商品', '选品', '调研', '爆款', 'listing', '文案', '标题', '描述', '分析', '图', '场景图', '白底图', '模特图', '换脸', 'a+'];

/** 从中文/中英混合自然语句里抽出真正的"主语品类"。
 *  例:
 *   "帮我做一个无线耳机品类的选品调研" → "无线耳机"
 *   "做一个 yoga mat 的 listing"      → "yoga mat"
 *   "找几个无线耳机爆款"               → "无线耳机"
 */
function extractKeyword(raw: string): string {
  let text = raw.trim();
  for (const w of FILLER_WORDS) text = text.replace(new RegExp(w, 'g'), ' ');
  for (const w of PURPOSE_WORDS) text = text.replace(new RegExp(w, 'gi'), ' ');
  text = text.replace(/[的了吗呢呀啊?？!！,，。.]/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  tokens.sort((a, b) => b.length - a.length);
  return tokens[0] || '';
}

/**
 * MockAgentRuntime
 * ----------------
 * 演示完整 Planner → Executor → Evaluator 工程化流程，无需 LLM API key。
 *
 * 推理逻辑（基于关键词的规则）:
 *  - 出现"图"/"模特"/"白底"  → 调用 image_generate
 *  - 出现"listing"/"标题"/"文案" → 调用 listing_generate
 *  - 出现"选品"/"调研"/"market research" → 调用 product_research
 *  - 否则 → 直接 text reply
 *
 * 真实接入 Claude 时，把这个文件换成 AnthropicAgentRuntime（接 Messages API streaming），
 * 其它代码零改动。
 */
@Injectable()
export class MockAgentRuntime implements AgentRuntime {
  readonly name = 'mock';
  private readonly logger = new Logger(MockAgentRuntime.name);

  constructor(
    private readonly registry: MCPRegistry,
    @Optional() private readonly billing?: BillingService,
  ) {}

  /** Best-effort flat charge so dev sessions hit the same billing surface as prod. */
  private async chargeTurn(req: AgentTurnRequest, messageId: string, out: Subject<AgentEvent>) {
    if (!this.billing) return;
    try {
      const result = await this.billing.chargeUsage({
        tenantId: req.tenantId,
        userId: req.userId,
        credits: MOCK_CREDITS_PER_TURN,
        refType: MOCK_FEATURE_CODE,
        refId: messageId,
        metadata: { conversationId: req.conversationId, runtime: 'mock' },
      });
      out.next({
        type: 'billing_charged',
        credits: MOCK_CREDITS_PER_TURN,
        balanceAfter: result.balanceAfter,
        featureCode: MOCK_FEATURE_CODE,
      });
    } catch (e: any) {
      this.logger.warn(`mock billing.chargeUsage failed tenant=${req.tenantId} msg=${messageId}: ${e?.message ?? e}`);
    }
  }

  converse(req: AgentTurnRequest): Observable<AgentEvent> {
    const subject = new Subject<AgentEvent>();
    this.run(req, subject).catch((err) => {
      this.logger.error(`Agent error: ${err?.message}`, err?.stack);
      subject.next({ type: 'message_complete', messageId: randomUUID(), stopReason: 'error' });
      subject.next({ type: 'done', conversationId: req.conversationId });
      subject.complete();
    });
    return subject.asObservable();
  }

  private async run(req: AgentTurnRequest, out: Subject<AgentEvent>) {
    const messageId = randomUUID();
    out.next({ type: 'message_start', messageId });

    const lastUser = req.history.filter((m) => m.role === 'user').at(-1);
    const text = (lastUser?.content || '').toLowerCase();
    const attachments = lastUser?.attachments ?? [];
    const hasImage = attachments.some((a) => a.mimeType.startsWith('image/'));

    // === Planner: 决策调哪些工具（可能多步）===
    await this.emitThinking(out, 'analyzing your request');

    // 自动注入 memory 上下文（recall preferences）
    const memCtx = await this.recallMemoryContext(req.tenantId);
    if (memCtx) await this.emitThinking(out, ` · recalled ${memCtx.count} memory items`);

    const plan = this.plan(text, hasImage, memCtx);
    const stepDesc = plan.steps.map((s) => s.tool).join(' → ') || 'reply directly';
    await this.emitThinking(out, ` · plan: ${stepDesc}`);

    if (plan.steps.length === 0) {
      await this.emitTextStream(out, plan.reply || this.defaultReply(memCtx));
      await this.chargeTurn(req, messageId, out);
      out.next({ type: 'message_complete', messageId, stopReason: 'end_turn' });
      out.next({ type: 'done', conversationId: req.conversationId });
      out.complete();
      return;
    }

    // 广播规划（前端可视化 DAG）
    out.next({
      type: 'plan',
      steps: plan.steps.map((s) => ({ id: s.id, tool: s.tool, dependsOn: s.dependsOn })),
    });

    // === Executor: 拓扑并行执行 (DAG) ===
    const stepResults = new Map<string, any>();           // stepId → output
    const stepResultsByTool: Record<string, any> = {};    // tool → output (向后兼容 evaluator)
    const completed = new Set<string>();
    const pending = new Map(plan.steps.map((s) => [s.id, s] as const));

    while (pending.size > 0) {
      // 找出本轮可调度的 steps（依赖全部已完成）
      const wave: typeof plan.steps = [];
      for (const step of pending.values()) {
        const deps = step.dependsOn ?? [];
        if (deps.every((d) => completed.has(d))) wave.push(step);
      }
      if (wave.length === 0) {
        await this.emitTextStream(out, '\n\n规划存在循环依赖，无法执行。');
        break;
      }

      // 并行跑本层
      const results = await Promise.allSettled(
        wave.map(async (step) => {
          const toolUseId = randomUUID();
          out.next({ type: 'tool_use_start', toolUseId, stepId: step.id, name: step.tool });

          // resolve inputs：把依赖步骤的 output 注入当前 input
          const input = this.resolveInputs(step, stepResults, stepResultsByTool, attachments);
          out.next({ type: 'tool_use_input_complete', toolUseId, input });

          const t0 = Date.now();
          try {
            const result = await this.registry.get(step.tool).execute(input, {
              tenantId: req.tenantId,
              userId: req.userId,
              conversationId: req.conversationId,
              emit: (e) => out.next(e),
            });
            out.next({
              type: 'tool_result',
              toolUseId,
              output: result.output,
              artifacts: result.artifacts,
              durationMs: Date.now() - t0,
            });
            return { step, result };
          } catch (err: any) {
            out.next({ type: 'tool_error', toolUseId, error: err.message });
            throw new Error(`step ${step.id} (${step.tool}) failed: ${err.message}`);
          }
        }),
      );

      let anyFailure: string | null = null;
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        const step = wave[i];
        pending.delete(step.id);
        if (r.status === 'fulfilled') {
          stepResults.set(step.id, r.value.result.output);
          stepResultsByTool[step.tool] = r.value.result.output;
          completed.add(step.id);
        } else {
          anyFailure = r.reason?.message ?? 'unknown';
        }
      }
      if (anyFailure) {
        await this.emitTextStream(out, `\n\n中途失败：${anyFailure}（已完成 ${completed.size}/${plan.steps.length} 步）`);
        await this.chargeTurn(req, messageId, out);
        out.next({ type: 'message_complete', messageId, stopReason: 'error' });
        out.next({ type: 'done', conversationId: req.conversationId });
        out.complete();
        return;
      }
    }

    // === Evaluator: 整体总结 ===
    const summary = plan.steps.length > 1
      ? this.evaluateChain(plan.steps.map((s) => s.tool), stepResultsByTool)
      : this.evaluate(plan.steps[0].tool, { output: stepResultsByTool[plan.steps[0].tool], artifacts: [] });
    await this.emitTextStream(out, summary);
    await this.chargeTurn(req, messageId, out);

    out.next({ type: 'message_complete', messageId, stopReason: 'tool_use' });
    out.next({ type: 'done', conversationId: req.conversationId });
    out.complete();
  }

  /** 把依赖步骤的输出注入到当前 step 的 input */
  private resolveInputs(
    step: { tool: string; input: any; dependsOn?: string[] },
    stepResults: Map<string, any>,
    stepResultsByTool: Record<string, any>,
    attachments: Array<{ assetId: string; cdnUrl: string; mimeType: string }>,
  ): any {
    const input: any = { ...step.input };

    // attachment auto-wire (用户上传的图)
    if (step.tool === 'image_generate' && attachments.length && !input.source_asset_id) {
      input.source_asset_id = attachments[0].assetId;
    }

    // listing 从 product_research 拿 keyword 当 category
    const pr = stepResultsByTool.product_research;
    if (step.tool === 'listing_generate' && pr && !input.category) input.category = pr.keyword;
    if (step.tool === 'image_generate' && pr && !input.prompt) {
      input.prompt = `${pr.keyword} product photography, studio lighting`;
    }
    return input;
  }

  private async recallMemoryContext(tenantId: string): Promise<{ count: number; brand?: string; market?: string } | null> {
    if (!this.registry.has('memory_recall')) return null;
    try {
      const r = await this.registry.get('memory_recall').execute(
        { category: 'preference' },
        { tenantId, userId: '' },
      );
      const items: any[] = r.output?.items ?? [];
      if (items.length === 0) return { count: 0 };
      const brand = items.find((i) => i.key === 'brand_name')?.value;
      const market = items.find((i) => i.key === 'main_market')?.value;
      return { count: items.length, brand, market };
    } catch {
      return null;
    }
  }

  private defaultReply(mem: any): string {
    const hint = mem?.brand ? `我记得你的品牌是 **${mem.brand}**。` : '';
    return `${hint}我可以帮你：上传商品图生成场景图/模特图、根据品类生成 Listing、做选品调研，或一句话"做完整商品上架"自动串联整个流程。`;
  }

  private plan(
    text: string,
    hasImage: boolean,
    mem: { brand?: string; market?: string } | null,
  ): { steps: Array<{ id: string; tool: string; input: any; dependsOn?: string[] }>; reply?: string } {
    const market = mem?.market || (/欧美|us|europe/.test(text) ? 'us' : /东南亚|sea/.test(text) ? 'sea' : 'us');
    const keyword = extractKeyword(text) || 'wireless earbuds';

    // 复合意图：完整上架 / 一条龙 / 全流程
    // DAG: research → (image || listing) 并行
    if (/完整上架|一条龙|全流程|端到端|launch|full/.test(text)) {
      return {
        steps: [
          { id: 's1', tool: 'product_research', input: { keyword_or_category: keyword, marketplace: 'US' } },
          { id: 's2', tool: 'image_generate', input: { feature_code: 'v03_compose_scene', market, count: 1 }, dependsOn: ['s1'] },
          {
            id: 's3',
            tool: 'listing_generate',
            input: { selling_points: ['premium quality', 'fast shipping', 'great value'], marketplace: 'US', brand: mem?.brand },
            dependsOn: ['s1'],
          },
        ],
      };
    }

    // 记忆操作
    if (/记住|记一下|remember|save (my|the)/i.test(text) && this.registry.has('memory_save')) {
      const m = text.match(/(?:品牌|brand)(?:是|名是|叫|name is)\s*[:：]?\s*([^\s,，。.]+)/i);
      if (m) return { steps: [{ id: 's1', tool: 'memory_save', input: { key: 'brand_name', value: m[1], category: 'brand' } }] };
      const mk = text.match(/(?:主要市场|main market|market is|主打)\s*[:：]?\s*(\w+)/i);
      if (mk) return { steps: [{ id: 's1', tool: 'memory_save', input: { key: 'main_market', value: mk[1], category: 'market' } }] };
    }
    if (/(我的|我们的).*?(品牌|market|偏好)|recall|记得我/.test(text) && this.registry.has('memory_recall')) {
      return { steps: [{ id: 's1', tool: 'memory_recall', input: { category: 'preference' } }] };
    }

    // 单步：出图
    if (hasImage || /图|model|模特|白底|场景图|换脸|商品图/.test(text)) {
      const feature = /模特|换脸|model/.test(text) ? 'v01_ai_model'
                    : /白底|纯色/.test(text)        ? 'v03_compose_white_bg'
                    : /场景|生活|lifestyle/.test(text)  ? 'v03_compose_scene'
                    : /a\+|卖点/.test(text)         ? 'v03_compose_a_plus'
                    : hasImage                       ? 'v03_compose_scene'
                    : 'v11_text_to_image';
      return {
        steps: [{ id: 's1', tool: 'image_generate', input: { feature_code: feature, prompt: text || undefined, market, count: feature === 'v01_ai_model' ? 4 : 1 } }],
      };
    }

    // 单步：listing
    if (/listing|标题|bullet|文案|描述/.test(text)) {
      const m = text.match(/品类[：:]\s*(\S+)/);
      return {
        steps: [{
          id: 's1',
          tool: 'listing_generate',
          input: {
            category: m?.[1] ?? keyword,
            selling_points: ['noise cancelling', 'long battery', 'comfortable fit'],
            marketplace: 'US',
            brand: mem?.brand,
          },
        }],
      };
    }

    // 单步：选品
    if (/选品|调研|research|爆款|找产品|market/.test(text)) {
      return { steps: [{ id: 's1', tool: 'product_research', input: { keyword_or_category: keyword, marketplace: 'US' } }] };
    }

    // Subagents 触发：合规审核 / 翻译 / 深度调研
    if (/审核|审查|合规|风险|critic|review/i.test(text) && this.registry.has('spawn_subagent')) {
      return { steps: [{ id: 's1', tool: 'spawn_subagent', input: { kind: 'critic', task: text } }] };
    }
    if (/翻译|本地化|translate|localize/i.test(text) && this.registry.has('spawn_subagent')) {
      return { steps: [{ id: 's1', tool: 'spawn_subagent', input: { kind: 'translator', task: text } }] };
    }
    // 复合：调研+文案+审核 (3 个并行 subagent)
    if (/深度调研|全面分析|文案.*?审核|端到端|deep dive/i.test(text) && this.registry.has('spawn_subagent')) {
      return {
        steps: [
          { id: 's1', tool: 'spawn_subagent', input: { kind: 'researcher', task: `深度调研 ${keyword}` } },
          { id: 's2', tool: 'spawn_subagent', input: { kind: 'writer', task: `为 ${keyword} 写 Amazon listing 文案` } },
          { id: 's3', tool: 'spawn_subagent', input: { kind: 'critic', task: `审查 "${keyword} premium quality" 类常见 listing 文案的合规风险` }, dependsOn: ['s2'] },
        ],
      };
    }

    return { steps: [] };
  }

  private evaluate(tool: string, result: any): string {
    if (tool === 'image_generate') {
      const n = result.artifacts?.length ?? 0;
      return `\n\n✓ 已为你生成 **${n} 张图**（${result.output.feature}）。点开下方卡片查看，满意可以右键保存。需要换个风格？告诉我新的 prompt。`;
    }
    if (tool === 'listing_generate') {
      return `\n\n✓ Listing 草稿已生成。标题 ${result.output.char_count?.title} 字符，符合 Amazon 限制。需要调语气/换市场，再让我改。`;
    }
    if (tool === 'product_research') {
      const top = result.output.candidates?.[0];
      return `\n\n✓ 调研完成。机会评分最高的候选：**${top?.title}**，BSR ${top?.bsr}，月销 ~${top?.monthly_sales_est} 件，opportunity ${top?.opportunity_score}。需要展开任一项详细分析？`;
    }
    if (tool === 'memory_save') {
      return `\n\n✓ 已记住 \`${result.output.key}\`。下次对话我会自动用到。`;
    }
    if (tool === 'memory_recall') {
      return `\n\n✓ 找到 ${result.output.count} 条记忆，已展开在上方。`;
    }
    return '\n\n✓ 完成。';
  }

  private evaluateChain(tools: string[], results: Record<string, any>): string {
    const pr = results.product_research;
    const lst = results.listing_generate;
    const lines: string[] = ['\n\n✓ **完整上架工作流执行完毕** —— 共 ' + tools.length + ' 步：'];
    let i = 1;
    if (pr) {
      lines.push(`\n${i++}. **选品调研** · 关键词 \`${pr.keyword}\`，找到 ${pr.candidate_count} 个候选，机会最高 ${pr.candidates?.[0]?.opportunity_score ?? '-'}`);
    }
    if (results.image_generate) {
      lines.push(`${i++}. **AI 出图** · ${results.image_generate.feature || results.image_generate.image_count + ' 张'}`);
    }
    if (lst) {
      lines.push(`${i++}. **Listing 文案** · 标题 ${lst.char_count?.title} 字符，5 条 bullets`);
    }
    lines.push('\n所有产物已展示在上方。可以分别再调整任一步。');
    return lines.join('\n');
  }

  private async emitThinking(out: Subject<AgentEvent>, text: string) {
    for (const ch of text) {
      out.next({ type: 'thinking_delta', delta: ch });
      await new Promise((r) => setTimeout(r, 8));
    }
  }

  private async emitTextStream(out: Subject<AgentEvent>, text: string) {
    for (const ch of text) {
      out.next({ type: 'text_delta', delta: ch });
      await new Promise((r) => setTimeout(r, 12));
    }
  }
}
