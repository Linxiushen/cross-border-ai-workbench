import { Injectable, Logger, Optional } from '@nestjs/common';
import { Observable, Subscriber } from 'rxjs';
import { randomUUID } from 'node:crypto';
import { MCPRegistry } from '../../../mcp/mcp.registry';
import { AgentEvent } from '../../../mcp/mcp.types';
import { AgentRuntime, AgentTurnRequest, assertAgentRunActive } from './agent-runtime.interface';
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
  private async chargeTurn(req: AgentTurnRequest, messageId: string, out: Subscriber<AgentEvent>) {
    if (!this.billing) return;
    await assertAgentRunActive(req);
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
    return new Observable((out) => {
      const ctrl = new AbortController();
      const abort = () => { ctrl.abort(req.signal?.reason); out.error(ctrl.signal.reason); };
      req.signal?.addEventListener('abort', abort, { once: true });
      if (req.signal?.aborted) abort();
      else this.run({ ...req, signal: ctrl.signal }, out).catch((err) => {
        if (ctrl.signal.aborted) return;
        if (/^agent_run_(not_active|state_unavailable)$/.test(err?.message)) { out.error(err); return; }
        this.logger.error(`Agent error: ${err?.message}`, err?.stack);
        out.next({ type: 'message_complete', messageId: randomUUID(), stopReason: 'error' });
        out.next({ type: 'done', conversationId: req.conversationId });
        out.complete();
      });
      return () => { req.signal?.removeEventListener('abort', abort); ctrl.abort(); };
    });
  }

  private async run(req: AgentTurnRequest, out: Subscriber<AgentEvent>) {
    await assertAgentRunActive(req);
    const messageId = randomUUID();
    out.next({ type: 'message_start', messageId });

    const lastUser = req.history.filter((m) => m.role === 'user').at(-1);
    const text = (lastUser?.content || '').toLowerCase();
    const attachments = lastUser?.attachments ?? [];
    const hasImage = attachments.some((a) => a.mimeType.startsWith('image/'));

    // === Planner: 决策调哪些工具（可能多步）===
    await this.emitThinking(out, 'analyzing your request');

    // 自动注入 memory 上下文（recall preferences）
    const memCtx = await this.recallMemoryContext(req);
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
    for (const step of plan.steps) out.next({ type: 'plan_step_status', stepId: step.id, status: 'pending' });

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
          out.next({ type: 'plan_step_status', stepId: step.id, status: 'running', toolUseId });
          out.next({ type: 'tool_use_start', toolUseId, stepId: step.id, name: step.tool });

          // resolve inputs：把依赖步骤的 output 注入当前 input
          const input = this.resolveInputs(step, stepResults, stepResultsByTool, attachments);
          out.next({ type: 'tool_use_input_complete', toolUseId, input });

          const t0 = Date.now();
          try {
            await assertAgentRunActive(req);
            const tool = this.registry.get(step.tool);
            if (tool.definition?.requiresApproval) throw new Error('该工具需要用户审批，请在真实 Agent 对话中运行');
            const result = await tool.execute(input, {
              tenantId: req.tenantId,
              userId: req.userId,
              conversationId: req.conversationId,
              agentRunId: req.agentRunId,
              assertRunActive: req.assertRunActive,
              signal: req.signal,
              emit: (e) => out.next(e),
            });
            req.signal?.throwIfAborted();
            // Some tools report an unavailable provider in a structured result.
            // That is a failed step, even when their Promise resolved normally.
            if (result.output?.error) throw new Error(String(result.output.error));
            out.next({
              type: 'tool_result',
              toolUseId,
              output: result.output,
              artifacts: result.artifacts,
              provenance: result.provenance,
              durationMs: Date.now() - t0,
            });
            out.next({ type: 'plan_step_status', stepId: step.id, status: 'done', toolUseId, durationMs: Date.now() - t0 });
            return { step, result };
          } catch (err: any) {
            req.signal?.throwIfAborted();
            if (/^agent_run_(not_active|state_unavailable)$/.test(err?.message)) throw err;
            const detail = /ANTHROPIC_API_KEY missing|LLM 未配置/.test(String(err?.message))
              ? '文案模型未配置，请先连接可用模型后重试。'
              : '工具执行失败，请检查该工具的连接配置后重试。';
            out.next({ type: 'tool_error', toolUseId, error: detail });
            out.next({ type: 'plan_step_status', stepId: step.id, status: 'failed', toolUseId, durationMs: Date.now() - t0 });
            throw new Error(`${step.tool}：${detail}`);
          }
        }),
      );

      req.signal?.throwIfAborted();
      const inactive = results.find((result) => result.status === 'rejected' && /^agent_run_(not_active|state_unavailable)$/.test(result.reason?.message));
      if (inactive?.status === 'rejected') throw inactive.reason;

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
        for (const step of pending.values()) out.next({ type: 'plan_step_status', stepId: step.id, status: 'skipped' });
        await this.emitTextStream(out, `\n\n本次工作流未全部完成（已完成 ${completed.size}/${plan.steps.length} 步）。${anyFailure}`);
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

  private async recallMemoryContext(req: AgentTurnRequest): Promise<{ count: number; brand?: string; market?: string } | null> {
    if (!this.registry.has('memory_recall')) return null;
    await assertAgentRunActive(req);
    try {
      const r = await this.registry.get('memory_recall').execute(
        { category: 'preference' },
        { tenantId: req.tenantId, userId: req.userId, conversationId: req.conversationId, agentRunId: req.agentRunId, assertRunActive: req.assertRunActive, signal: req.signal },
      );
      const items: any[] = r.output?.items ?? [];
      if (items.length === 0) return { count: 0 };
      const brand = items.find((i) => i.key === 'brand_name')?.value;
      const market = items.find((i) => i.key === 'main_market')?.value;
      return { count: items.length, brand, market };
    } catch {
      req.signal?.throwIfAborted();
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
      const n = result.output.image_count ?? result.artifacts?.length ?? 0;
      return `\n\n✓ 已为你生成 **${n} 张图**（${result.output.feature}）。点开下方卡片查看，满意可以右键保存。需要换个风格？告诉我新的 prompt。`;
    }
    if (tool === 'listing_generate') {
      return `\n\n✓ Listing 草稿已生成。${this.listingDetails(result.output)}。上架前请复核文案与校验提示。`;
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
      lines.push(`${i++}. **Listing 文案** · ${this.listingDetails(lst)}`);
    }
    lines.push('\n所有产物已展示在上方。可以分别再调整任一步。');
    return lines.join('\n');
  }

  private listingDetails(output: any): string {
    const title = typeof output?.title === 'string' ? output.title : '';
    const titleDetail = title ? `标题 ${title.length} 字符` : '未返回标题';
    const bullets = Array.isArray(output?.bullets) ? output.bullets.filter((item: unknown) => typeof item === 'string' && item.trim()).length : 0;
    return `${titleDetail}，${bullets} 条 bullets`;
  }

  private async emitThinking(out: Subscriber<AgentEvent>, text: string) {
    for (const ch of text) {
      if (out.closed) return;
      out.next({ type: 'thinking_delta', delta: ch });
      await new Promise((r) => setTimeout(r, 8));
    }
  }

  private async emitTextStream(out: Subscriber<AgentEvent>, text: string) {
    for (const ch of text) {
      if (out.closed) return;
      out.next({ type: 'text_delta', delta: ch });
      await new Promise((r) => setTimeout(r, 12));
    }
  }
}
