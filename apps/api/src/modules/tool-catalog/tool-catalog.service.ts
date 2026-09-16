import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MCPRegistry } from '../../mcp/mcp.registry';
import { MCPToolDefinition, MCPToolResult } from '../../mcp/mcp.types';
import { ListToolsQueryDto } from './dto/tool-catalog.dto';

export interface ToolCatalogEntry {
  name: string;
  description: string;
  inputSchema: any;
  category: string;
  estimateCredits: number | null;
  preferredTier: string | null;
  complexity: string | null;
  requiresApproval: boolean;
  avgDurationSec: number | null;
  cacheTtlSeconds: number | null;
  likelyFollowedBy: string[];
}

export interface ToolCatalogPage {
  items: ToolCatalogEntry[];
  total: number;
  page: number;
  pageSize: number;
  categories: Array<{ key: string; count: number }>;
}

/**
 * ToolCatalogService — 把 MCPRegistry 的内存目录暴露成
 * 分页、可搜索、可分类的 REST 视图，供 /tool-catalog 调试器使用。
 *
 * 设计权衡:
 *   - 工具是进程内全局注册（@Global() MCPModule），不分租户 —— 列表本身无 tenantId 隔离
 *   - 执行 (invoke) 时强行注入 tenantId / userId 到 MCPToolContext，
 *     保证下层工具读写库时仍然按租户隔离
 *   - 类别从工具 name 前缀派生（如 `image_generation` → image; `keyword_intel.reverse_asin` → keyword_intel）
 *     无需在 MCPToolDefinition 里再加字段
 */
@Injectable()
export class ToolCatalogService {
  private readonly logger = new Logger(ToolCatalogService.name);

  constructor(private readonly registry: MCPRegistry) {}

  list(query: ListToolsQueryDto): ToolCatalogPage {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 24, 1), 100);
    const q = (query.q ?? '').trim().toLowerCase();
    const category = (query.category ?? '').trim();

    const all = this.registry.list().map((d) => this.toEntry(d));

    // category facet — derived once before filtering so chips count全量
    const facet = new Map<string, number>();
    for (const e of all) {
      facet.set(e.category, (facet.get(e.category) ?? 0) + 1);
    }
    const categories = Array.from(facet.entries())
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

    let filtered = all;
    if (category) {
      filtered = filtered.filter((e) => e.category === category);
    }
    if (q) {
      filtered = filtered.filter((e) => {
        const hay = `${e.name} ${e.description}`.toLowerCase();
        return hay.includes(q);
      });
    }

    // stable order: by name
    filtered.sort((a, b) => a.name.localeCompare(b.name));

    const total = filtered.length;
    const start = (page - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    return { items, total, page, pageSize, categories };
  }

  get(name: string): ToolCatalogEntry {
    if (!this.registry.has(name)) throw new NotFoundException(`tool not found: ${name}`);
    return this.toEntry(this.registry.get(name).definition);
  }

  /**
   * Invoke a registered tool — tenant scoping is enforced by injecting the
   * caller's tenantId/userId into MCPToolContext. The underlying tool implementations
   * already use ctx.tenantId for any DB writes; this method never lets a caller
   * override that.
   */
  async invoke(
    name: string,
    input: Record<string, unknown>,
    tenantId: string,
    userId: string,
  ): Promise<{
    tool: string;
    durationMs: number;
    result: MCPToolResult;
  }> {
    const tool = this.registry.get(name); // throws NotFoundException if missing
    const startedAt = Date.now();
    this.logger.log(
      `invoke tool=${name} tenant=${tenantId} user=${userId} inputKeys=${Object.keys(input ?? {}).join(',') || '(none)'}`,
    );

    const result = await tool.execute(input ?? {}, {
      tenantId,
      userId,
      // no emit/trackCreditUsage — the debugger UI consumes the final result only.
    });

    const durationMs = Date.now() - startedAt;
    this.logger.log(`invoke done tool=${name} tenant=${tenantId} duration=${durationMs}ms`);
    return { tool: name, durationMs, result };
  }

  // ─────────────────────────── helpers ───────────────────────────

  private toEntry(d: MCPToolDefinition): ToolCatalogEntry {
    const estimateCredits = typeof d.estimateCredits === 'function'
      ? safeEstimate(d.estimateCredits)
      : null;
    return {
      name: d.name,
      description: d.description,
      inputSchema: d.input_schema,
      category: deriveCategory(d.name),
      estimateCredits,
      preferredTier: d.preferredTier ?? null,
      complexity: d.complexity ?? null,
      requiresApproval: !!d.requiresApproval,
      avgDurationSec: d.avgDurationSec ?? null,
      cacheTtlSeconds: d.cache?.ttlSeconds ?? null,
      likelyFollowedBy: Array.isArray(d.likelyFollowedBy) ? d.likelyFollowedBy : [],
    };
  }
}

/** estimateCredits 是工具自定义函数 —— 用 {} 试算一次以给 UI 一个 baseline；失败则 null。 */
function safeEstimate(fn: (input: any) => number): number | null {
  try {
    const v = fn({});
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Derive a category from the tool name.
 *
 *   image_generation          → image
 *   listing_generation        → listing
 *   keyword_intel.reverse_asin → keyword_intel
 *   ppc_autopilot.tick        → ppc_autopilot
 *   memory_save / memory_recall → memory
 *
 * 优先使用 dot-separated namespace（更精确），否则按 snake_case 头 token。
 */
function deriveCategory(name: string): string {
  if (name.includes('.')) {
    const head = name.split('.', 1)[0]!;
    return head;
  }
  const parts = name.split('_');
  if (parts.length === 1) return parts[0]!;
  // 大多数工具是 <domain>_<verb>，把 domain 当作类别
  return parts[0]!;
}
