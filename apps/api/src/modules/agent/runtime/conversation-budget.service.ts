import { Injectable, Logger } from '@nestjs/common';

export interface ConversationBudget {
  maxSteps: number;
  maxUsdCost: number;
  // 软警告阈值（0..1 比例）—— 到达后在 SSE 流里推一条 system message 提示
  warnAt: number;
}

export interface BudgetState {
  conversationId: string;
  steps: number;
  usdSpent: number;
  warnedAt: number | null; // ms timestamp，避免反复 warn
}

/**
 * Per-conversation 资源预算 —— 单次对话 token / steps / dollar 上限。
 *
 * 为什么需要这层（model-router 已经有 tenant 月度预算）:
 *   - 月度预算保护财务；这里保护"卡死的对话"——agent 陷入死循环或工具反复失败时，10 step 内就能烧 $5
 *   - 在用户的 single conversation 视角里给出明确终止信号，而不是月底突然被 cut
 *   - cron job / API caller 可以传自己更低的 budget（如 $0.10），不靠全局
 *
 * 用法 (在 AnthropicAgentRuntime 主循环里):
 *   for (step = 0; step < maxSteps; step++) {
 *     const check = budget.check(state);
 *     if (check.shouldStop) { emit abort; break; }
 *     if (check.shouldWarn) emit warn;
 *     // ... do turn
 *     budget.recordStep(state, { inputTokens, outputTokens, model });
 *   }
 */
@Injectable()
export class ConversationBudgetService {
  private readonly logger = new Logger(ConversationBudgetService.name);

  // 价格（与 ModelRouter 一致）
  private static readonly PRICE_PER_1K: Record<string, { in: number; out: number }> = {
    'claude-haiku-4-5-20251001': { in: 0.0008, out: 0.004 },
    'claude-sonnet-4-6': { in: 0.003, out: 0.015 },
    'claude-opus-4-7': { in: 0.015, out: 0.075 },
  };

  /** 默认预算（覆盖 95% 普通对话）。可被请求覆盖。*/
  static defaults(): ConversationBudget {
    return { maxSteps: 20, maxUsdCost: 2.0, warnAt: 0.8 };
  }

  /** 初始化 state（agent runtime 每个 converse 调一次）*/
  newState(conversationId: string): BudgetState {
    return { conversationId, steps: 0, usdSpent: 0, warnedAt: null };
  }

  /**
   * 调用前检查：是否应该停？是否要 warn？
   * 返回 stop=true 时调用者应该在流里 emit 一条 graceful abort 然后 break。
   */
  check(
    state: BudgetState,
    budget: ConversationBudget = ConversationBudgetService.defaults(),
  ): {
    shouldStop: boolean;
    stopReason?: 'max_steps' | 'max_cost';
    shouldWarn: boolean;
    progress: { stepsPct: number; costPct: number };
  } {
    const stepsPct = state.steps / budget.maxSteps;
    const costPct = state.usdSpent / budget.maxUsdCost;

    if (state.steps >= budget.maxSteps) {
      return { shouldStop: true, stopReason: 'max_steps', shouldWarn: false, progress: { stepsPct, costPct } };
    }
    if (state.usdSpent >= budget.maxUsdCost) {
      return { shouldStop: true, stopReason: 'max_cost', shouldWarn: false, progress: { stepsPct, costPct } };
    }
    const overWarn = stepsPct >= budget.warnAt || costPct >= budget.warnAt;
    const shouldWarn = overWarn && !state.warnedAt;
    return { shouldStop: false, shouldWarn, progress: { stepsPct, costPct } };
  }

  /** 记一步的 token + 估算成本 */
  recordStep(
    state: BudgetState,
    usage: { model: string; inputTokens: number; outputTokens: number },
  ): { addedUsd: number } {
    state.steps += 1;
    const price =
      ConversationBudgetService.PRICE_PER_1K[usage.model] ??
      ConversationBudgetService.PRICE_PER_1K['claude-sonnet-4-6'];
    const usd = (usage.inputTokens / 1000) * price.in + (usage.outputTokens / 1000) * price.out;
    state.usdSpent += usd;
    return { addedUsd: usd };
  }

  /** 标记已 warn，避免重复发送 */
  markWarned(state: BudgetState) {
    state.warnedAt = Date.now();
  }

  /** 渲染一段给用户看的 abort 文本 */
  abortMessage(stopReason: 'max_steps' | 'max_cost', state: BudgetState, budget: ConversationBudget): string {
    if (stopReason === 'max_steps') {
      return `[预算守门] 这轮对话已经用了 ${state.steps} 步（上限 ${budget.maxSteps}）。要继续请新开对话或在请求里显式提高 maxSteps。当前已花费约 $${state.usdSpent.toFixed(3)}。`;
    }
    return `[预算守门] 这轮对话已花费约 $${state.usdSpent.toFixed(3)}（上限 $${budget.maxUsdCost.toFixed(2)}）。先停下来，请新开对话继续；如需更高上限可在请求里覆盖 maxUsdCost。`;
  }

  /** 渲染软警告 */
  warnMessage(state: BudgetState, budget: ConversationBudget): string {
    return `[提示] 已用 ${state.steps}/${budget.maxSteps} 步，花费约 $${state.usdSpent.toFixed(3)}/$${budget.maxUsdCost.toFixed(2)}。再几步就到上限。`;
  }
}
