import { ModuleRef } from '@nestjs/core';
import { WebSearchService } from '../../modules/web-search/web-search.service';
import { ProvenanceTag } from '../mcp.types';

/**
 * tool-grounding —— 给**所有 MCP 工具**一个统一的"联网取真实市场资料"入口。
 *
 * 目的：把 listing_generate 里验证过的 grounding 套路抽成可复用工具，让每个**生成/分析类**
 * 工具都能用真实数据兜底——结果"跟业务非常贴合"，而不是模型凭空编（违反 [[data-honesty]]）。
 *
 * 取数优先级：
 *   1. 调用方已握有的真实数据(seed，如关键词/竞品标题) → source 'provided'
 *   2. WebSearchService.groundingBlock(query)（WEB_SEARCH_PROVIDER 配了才有，prod=qwen）→ 'web_search'
 *   3. 都没有 → 'none'，调用方必须诚实把 provenance 标成 'estimated' 并提示"未联网、勿轻信数字"
 *
 * 绝不抛错：任何失败都降级成 {text:'', source:'none'}。
 */
export interface ToolGrounding {
  /** 可直接拼进 LLM prompt 的真实资料块；source==='none' 时为空串。 */
  text: string;
  source: 'web_search' | 'provided' | 'none';
  /** web 搜索的 provider / provenance 来源（source==='web_search' 时有）。 */
  provider?: string;
  resultCount: number;
}

const MAX_GROUNDING_CHARS = 3500;

export async function gatherGrounding(
  moduleRef: ModuleRef,
  opts: { query: string; market?: string; count?: number; seed?: string; seedLabel?: string },
): Promise<ToolGrounding> {
  // 1) 调用方提供的真实数据优先（最贴业务、零延迟）。
  if (opts.seed && opts.seed.trim()) {
    return {
      text: `${opts.seedLabel ?? '已知真实数据'}：\n${opts.seed.trim().slice(0, MAX_GROUNDING_CHARS)}`,
      source: 'provided',
      resultCount: 0,
    };
  }
  // 2) 联网搜索。
  try {
    const ws = moduleRef.get(WebSearchService, { strict: false }) as WebSearchService | undefined;
    const q = (opts.query ?? '').trim();
    if (ws && ws.isConfigured() && q) {
      const g = await ws.groundingBlock(q, { count: opts.count ?? 6, market: opts.market });
      if (g && g.text) {
        return {
          text: g.text.slice(0, MAX_GROUNDING_CHARS),
          source: 'web_search',
          provider: g.provenance?.source ?? ws.providerName(),
          resultCount: g.results.length,
        };
      }
    }
  } catch {
    /* grounding 是尽力而为，失败就降级 */
  }
  // 3) 拿不到。
  return { text: '', source: 'none', resultCount: 0 };
}

/**
 * 生成可拼进 LLM prompt 的资料段：有真实资料就给资料 + "据此作答"，
 * 没有就给一条强约束——不许编造具体数字/ASIN/搜索量/排名。
 */
export function groundingPromptBlock(g: ToolGrounding, topic: string): string {
  if (g.source === 'none') {
    return (
      `\n（未取得「${topic}」的实时联网资料：请基于通用电商常识谨慎作答，` +
      `**绝对不要编造**具体数字/ASIN/搜索量/排名/星级，凡不确定的量化值必须标注为"推测"。）`
    );
  }
  return `\n以下是${g.source === 'web_search' ? '联网搜到的' : '调用方提供的'}真实资料（请据此作答，只提炼其中出现的真实信号，不要编造未出现的数字）：\n${g.text}`;
}

/** 把 grounding 合并进既有 provenance：联网/真实数据 grounding → 'mixed' 并补充来源说明。 */
export function groundedProvenance(base: ProvenanceTag, g: ToolGrounding): ProvenanceTag {
  if (g.source === 'none') return base;
  const src = g.source === 'web_search' ? `联网搜索(${g.provider ?? 'web'})` : '调用方提供的真实数据';
  const note = `${base.note ?? ''} 市场信号来自${src} grounding；分析为 AI 生成，需人工复核。`.trim();
  return { ...base, source: 'mixed', note };
}
