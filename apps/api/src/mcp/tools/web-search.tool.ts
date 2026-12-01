import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { WebSearchService } from '../../modules/web-search/web-search.service';

/**
 * MCP tool `web_search` — gives the agent loop live internet access.
 *
 * This is the capability DeepSeek's API lacks: the model can now CALL this tool
 * (function calling) to fetch real web results instead of guessing. Results
 * carry provenance — when no provider is configured the tool returns an empty
 * list mapped to source 'synthetic' with an honest "not fabricated, no data fetched"
 * note (the service's internal 'unavailable' tag is not a valid ProvenanceSource).
 */
@Injectable()
export class WebSearchTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'web_search',
    description:
      '联网搜索 · 实时网页检索。给定查询返回真实网页标题/摘要/URL,用于核实事实、查竞品、查行情、补充模型不知道的新信息。' +
      '⚠ 这是模型唯一的联网入口 —— 凡涉及"当前/最新/真实"的数字(价格、排名、销量、新闻)都应先用本工具检索再回答,不要凭记忆编造。' +
      'provenance.source = "real" 表示已联网拿到真实结果;"synthetic" 表示后台未配置搜索 provider 或无结果(此时返回的是空列表而非编造数据,note 会注明未联网,应如实说明无法联网,不要编造检索结果)。',
    avgDurationSec: 6,
    preferredTier: 'haiku',
    complexity: 'low',
    cache: { ttlSeconds: 600 },
    likelyFollowedBy: ['product_research', 'competitor_compare', 'keyword_mining'],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索查询(自然语言或关键词)' },
        count: { type: 'number', description: '返回结果数(1-20,默认 6)' },
        market: { type: 'string', description: '市场/语言提示,如 en-US / zh-CN' },
        freshness: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: '时效窗口(可选)' },
      },
      required: ['query'],
    },
    estimateCredits: () => 10,
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    ctx.signal?.throwIfAborted();
    const svc = this.moduleRef.get(WebSearchService, { strict: false });
    const query = String(input?.query ?? '').trim();
    if (!query) {
      return { output: { error: 'query required' }, creditsCharged: 0 };
    }
    const resp = await svc.search(query, {
      count: typeof input?.count === 'number' ? input.count : undefined,
      market: input?.market ? String(input.market) : undefined,
      freshness: input?.freshness,
      signal: ctx.signal,
    });
    ctx.signal?.throwIfAborted();

    const live = resp.provenance.source === 'real';
    return {
      output: {
        query: resp.query,
        provider: resp.provider,
        resultCount: resp.results.length,
        results: resp.results.map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet,
          publishedDate: r.publishedDate,
        })),
        _warning: live
          ? undefined
          : '联网搜索未配置或无结果 —— 后台未设置 WEB_SEARCH_PROVIDER/API key。请如实告诉用户当前无法联网,不要编造检索结果。',
      },
      artifacts: [
        {
          kind: 'json' as const,
          text: `web_search "${query}" → ${resp.results.length} results (${resp.provider}/${resp.provenance.source})`,
        },
      ],
      creditsCharged: live ? 10 : 0,
      provenance: live
        ? {
            source: 'real',
            confidence: resp.provenance.confidence,
            freshness: resp.provenance.fetchedAt,
            note: resp.provenance.note,
          }
        : {
            // Service returned 'unavailable' (not a valid ProvenanceSource); map to the
            // honest under-claim 'synthetic'. The list is EMPTY (no provider/no results),
            // not fabricated — say so in the note and DON'T emit a fresh fetchedAt
            // timestamp that would falsely imply data was just fetched.
            source: 'synthetic',
            confidence: 0,
            note:
              resp.provenance.note ||
              '联网搜索 provider 未配置或无结果 —— 返回空列表(未抓取到任何数据,非编造)。',
          },
    };
  }
}
