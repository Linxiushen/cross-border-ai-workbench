import { AgentStep, stringifyCompact } from './agent-types';

/**
 * Scratchpad —— agent 的工作记忆。
 *
 * ReAct 的核心是把过往的 (Thought, Action, Observation) 回灌进下一轮 prompt,
 * 让 LLM 看到"我已经做过什么、得到了什么",从而决定下一步。
 *
 * 关键工程点:
 *   - 预算控制:观察(observation)往往很长(检索结果/HTTP body),不截断会很快撑爆 context。
 *     这里对单条观察截断,并在总长超限时**保留最近 N 步 + 最早 1 步**(首步常含目标关键信息)。
 *   - 错误可见:工具出错的观察会带 [ERROR] 前缀,引导 agent 换策略而不是重复犯错。
 */
export class Scratchpad {
  private steps: AgentStep[] = [];

  constructor(
    /** 单条 observation 最大字符数 */
    private readonly obsMaxLen = 800,
    /** 渲染进 prompt 的总字符预算 */
    private readonly renderBudget = 6000,
  ) {}

  get length(): number {
    return this.steps.length;
  }

  all(): AgentStep[] {
    return this.steps.slice();
  }

  last(): AgentStep | undefined {
    return this.steps[this.steps.length - 1];
  }

  /** 调过的工具(去重保序) */
  toolsUsed(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of this.steps) {
      if (s.tool && !seen.has(s.tool)) {
        seen.add(s.tool);
        out.push(s.tool);
      }
    }
    return out;
  }

  /** 记一步;observation 自动截断 */
  push(step: Omit<AgentStep, 'index' | 'observation'> & { observation: any }): AgentStep {
    const obs = stringifyCompact(step.observation, this.obsMaxLen);
    const full: AgentStep = {
      index: this.steps.length + 1,
      thought: step.thought,
      tool: step.tool,
      toolInput: step.toolInput,
      observation: step.error ? `[ERROR] ${obs}` : obs,
      error: step.error,
      durationMs: step.durationMs,
    };
    this.steps.push(full);
    return full;
  }

  /** 渲染单步为 ReAct 文本块 */
  private renderStep(s: AgentStep): string {
    const lines = [`[第 ${s.index} 步]`, `思考: ${s.thought}`];
    if (s.tool) {
      lines.push(`行动: ${s.tool}`);
      lines.push(`行动输入: ${stringifyCompact(s.toolInput ?? {}, 400)}`);
      lines.push(`观察: ${s.observation}`);
    }
    return lines.join('\n');
  }

  /**
   * 渲染整个 scratchpad 进 prompt,带预算裁剪。
   * 超预算时:保留首步(常含目标拆解) + 尽量多的最近步,中间用占位符省略。
   */
  render(): string {
    if (this.steps.length === 0) return '(还没有任何行动)';
    const rendered = this.steps.map((s) => this.renderStep(s));
    const total = rendered.reduce((n, r) => n + r.length + 2, 0);
    if (total <= this.renderBudget) return rendered.join('\n\n');

    // 预算裁剪:从最近往前塞,直到接近预算;首步若没被纳入,补在最前
    const kept: string[] = [];
    let used = 0;
    for (let i = rendered.length - 1; i >= 0; i--) {
      const r = rendered[i];
      if (used + r.length > this.renderBudget && kept.length > 0) break;
      kept.unshift(r);
      used += r.length + 2;
    }
    const firstIncluded = kept[0] === rendered[0];
    const omitted = this.steps.length - kept.length;
    const parts: string[] = [];
    if (!firstIncluded) {
      parts.push(rendered[0]);
      parts.push(`… (省略中间 ${omitted - 1} 步) …`);
    } else if (omitted > 0) {
      parts.push(`… (省略较早的 ${omitted} 步) …`);
    }
    parts.push(...kept);
    return parts.join('\n\n');
  }

  /** 导出供结果返回(history 只留最近 maxSteps 步明细,避免 run row 过大) */
  export(maxSteps = 20): AgentStep[] {
    if (this.steps.length <= maxSteps) return this.all();
    return this.steps.slice(-maxSteps);
  }
}
