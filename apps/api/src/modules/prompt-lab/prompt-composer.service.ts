import { Injectable } from '@nestjs/common';
import { TemplateEngineService } from './template-engine.service';

/**
 * PromptComposerService —— 结构化 prompt 组装（"爱马仕/Hermes" 风格的分段 system prompt）
 *
 * 把一个 system prompt 拆成有语义的 section，每段独立可复用、可 A/B、可按需省略：
 *   role         角色定位（你是谁）
 *   objective    本次任务目标
 *   context      检索/记忆注入的上下文（RAG chunk、用户记忆…）
 *   constraints  硬约束（合规、字数、语气）
 *   tools        可用工具说明
 *   fewShot      少样本示例（由 FewShotSelector 动态挑选）
 *   outputFormat 输出格式契约
 *   reasoning    是否要求显式 step-by-step
 *
 * 每段都过模板引擎，所以段内可以写 {{var}} / {{#if}} / {{#each}}。
 * 组装顺序固定（经验上 role→objective→context→constraints→tools→fewShot→outputFormat→reasoning），
 * 每段加 XML-ish 包裹标签 —— Anthropic 对 <section>...</section> 边界识别更稳。
 */

export interface PromptSection {
  /** 段名，作为 XML 包裹标签 */
  tag: string;
  /** 模板内容 */
  template: string;
  /** 该段是否启用（默认 true）；可传 false 做 ablation */
  enabled?: boolean;
}

export interface ComposeSpec {
  sections: PromptSection[];
  /** 模板变量 */
  data?: Record<string, any>;
  /** 复用的局部模板 */
  partials?: Record<string, string>;
  /** 是否用 XML 标签包裹各段（默认 true） */
  wrap?: boolean;
  strict?: boolean;
}

export interface ComposeResult {
  system: string;
  /** 每段渲染后的明细（调试 / 审计 / token 归因用） */
  sections: { tag: string; text: string; tokens: number; skipped: boolean }[];
  totalTokens: number;
  missing: string[];
}

/** 推荐的 section 排列顺序（越靠前权重越高） */
export const CANONICAL_ORDER = [
  'role',
  'objective',
  'context',
  'constraints',
  'tools',
  'few_shot',
  'examples',
  'output_format',
  'reasoning',
] as const;

@Injectable()
export class PromptComposerService {
  constructor(private readonly engine: TemplateEngineService) {}

  compose(spec: ComposeSpec): ComposeResult {
    const wrap = spec.wrap ?? true;
    const data = spec.data ?? {};
    const allMissing: string[] = [];
    const detail: ComposeResult['sections'] = [];

    const ordered = this.orderSections(spec.sections);
    const parts: string[] = [];

    for (const sec of ordered) {
      const enabled = sec.enabled ?? true;
      if (!enabled) {
        detail.push({ tag: sec.tag, text: '', tokens: 0, skipped: true });
        continue;
      }
      const r = this.engine.render(sec.template, data, {
        strict: spec.strict,
        partials: spec.partials,
      });
      allMissing.push(...r.missing);
      const trimmed = r.text.trim();
      if (!trimmed) {
        // 渲染后为空（比如 {{#if}} 整段被裁掉）→ 跳过，不留空标签
        detail.push({ tag: sec.tag, text: '', tokens: 0, skipped: true });
        continue;
      }
      const block = wrap ? `<${sec.tag}>\n${trimmed}\n</${sec.tag}>` : trimmed;
      parts.push(block);
      detail.push({
        tag: sec.tag,
        text: trimmed,
        tokens: this.engine.estimateTokens(trimmed),
        skipped: false,
      });
    }

    const system = parts.join('\n\n');
    return {
      system,
      sections: detail,
      totalTokens: this.engine.estimateTokens(system),
      missing: [...new Set(allMissing)],
    };
  }

  /**
   * token 预算裁剪 —— 当组装结果超预算时，按段优先级从低到高丢弃 / 截断 context。
   * 策略：先丢可选的 few_shot/examples，再截断 context（保留头部），role/constraints 永不动。
   */
  composeWithinBudget(spec: ComposeSpec, maxTokens: number): ComposeResult {
    let result = this.compose(spec);
    if (result.totalTokens <= maxTokens) return result;

    const droppable = ['examples', 'few_shot'];
    const working = spec.sections.map((s) => ({ ...s }));

    // 1) 逐个关闭可丢弃段
    for (const tag of droppable) {
      if (result.totalTokens <= maxTokens) break;
      const sec = working.find((s) => s.tag === tag);
      if (sec) {
        sec.enabled = false;
        result = this.compose({ ...spec, sections: working });
      }
    }
    if (result.totalTokens <= maxTokens) return result;

    // 2) 截断 context（保留信息密度最高的开头）
    const ctxSec = working.find((s) => s.tag === 'context');
    if (ctxSec) {
      const rendered = this.engine.render(ctxSec.template, spec.data ?? {}, {
        partials: spec.partials,
      });
      const overshoot = result.totalTokens - maxTokens;
      const keepChars = Math.max(0, rendered.text.length - overshoot * 4 - 50);
      ctxSec.template = rendered.text.slice(0, keepChars) + '\n…[context truncated to fit budget]';
      result = this.compose({ ...spec, sections: working });
    }
    return result;
  }

  private orderSections(sections: PromptSection[]): PromptSection[] {
    const rank = (tag: string) => {
      const i = CANONICAL_ORDER.indexOf(tag as any);
      return i === -1 ? CANONICAL_ORDER.length + 1 : i;
    };
    // 稳定排序：已知 tag 按 canonical 顺序，未知 tag 保持原相对位置并排在已知段后
    return sections
      .map((s, idx) => ({ s, idx }))
      .sort((a, b) => {
        const ra = rank(a.s.tag);
        const rb = rank(b.s.tag);
        if (ra !== rb) return ra - rb;
        return a.idx - b.idx;
      })
      .map((x) => x.s);
  }
}
