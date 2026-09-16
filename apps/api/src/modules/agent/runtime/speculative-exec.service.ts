import { Injectable, Logger, Optional } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult } from '../../../mcp/mcp.types';
import { ToolCacheService } from '../../../mcp/tool-cache.service';

interface SpecRecord {
  toolUseId: string;
  toolName: string;
  partialJson: string;
  attemptedHashes: Set<string>;
  promise?: Promise<MCPToolResult>; // 当前正在跑的 speculative fetch
  resultForInput?: { input: any; result: MCPToolResult }; // 已完成的、可能匹配的结果
}

/**
 * Speculative Tool Execution
 *
 * 背景: Claude streaming 时 tool_use 的 input 是逐 token 来的（content_block_delta type=input_json_delta）。
 * 完整 input 出来之前我们什么都不做 = 浪费几百毫秒。如果是 cacheable 工具且 input 已部分可解析，
 * 而部分输入 hash 又恰好命中缓存，就可以提前 fire 一次 lookup —— 反正 hash 不变最终结果一致。
 *
 * 算法:
 *   1. tool_use_start: 新建 SpecRecord，partialJson = ""
 *   2. tool_use_input_delta: 累加 partialJson，尝试 JSON.parse；成功且与历史 attempt 不同 → 触发 cache lookup
 *   3. tool_use_input_complete: 取最终 input，如果 hash == 最近一次 speculative attempt 的 hash 且 promise 已 resolve → 直接返回
 *      否则 fall through 到正常 execute 路径
 *
 * 工程权衡:
 *   - 只对 cacheable 工具有意义（非 cacheable 直接 execute 会有副作用，不能 speculative 跑）
 *   - JSON.parse 部分输入大概率失败 —— Claude 通常一次性输出小 object，分段不多；多数情况下只在 complete 时 parse 成功
 *   - 但即使失败也无害（cache lookup 是只读 + 不消耗 credits）
 *   - 不做"猜测下一个字段"，那是引入正确性 bug 的方向
 */
@Injectable()
export class SpeculativeToolService {
  private readonly logger = new Logger(SpeculativeToolService.name);
  // ops 看效果用
  private stats = { attempts: 0, hits: 0, savedMs: 0 };

  constructor(@Optional() private readonly toolCache?: ToolCacheService) {}

  newRecord(toolUseId: string, toolName: string): SpecRecord {
    return { toolUseId, toolName, partialJson: '', attemptedHashes: new Set() };
  }

  /**
   * 处理 input_json_delta：累加 partial，尝试 speculative lookup。
   * 失败 / 无意义都静默跳过（不抛错，不阻塞流）。
   */
  onPartialJson(rec: SpecRecord, partialJson: string, tool: MCPTool, tenantId: string, ctx: MCPToolContext) {
    rec.partialJson += partialJson;
    if (!tool.definition.cache || !this.toolCache) return;
    // 必要条件：完整成对的 {} （否则 JSON.parse 一定失败）
    if (!isBalanced(rec.partialJson)) return;
    let parsed: any;
    try {
      parsed = JSON.parse(rec.partialJson);
    } catch {
      return;
    }
    // hash 一致表示已经试过这个 input，不重复
    const hash = canonicalHash(parsed);
    if (rec.attemptedHashes.has(hash)) return;
    rec.attemptedHashes.add(hash);
    this.stats.attempts++;

    // 用 runWithCache 但传一个 "假" fn —— 我们只想拿命中结果，未命中时让真正 execute 走原路径
    // 用一个 marker 区分命中/miss
    const startedAt = Date.now();
    rec.promise = this.toolCache
      .runWithCache(tool, tenantId, parsed, () => Promise.reject(new Error('__spec_miss__')))
      .then((r) => {
        if ((r as any)._cacheHit) {
          this.stats.hits++;
          this.stats.savedMs += Date.now() - startedAt;
          rec.resultForInput = { input: parsed, result: r };
          this.logger.debug(`spec HIT tool=${tool.definition.name} (saved ~${Date.now() - startedAt}ms)`);
        }
        return r;
      })
      .catch((err) => {
        if (err?.message === '__spec_miss__') {
          // 缓存未命中：丢弃 speculative promise，真正 execute 走正常 path
          rec.promise = undefined;
          return Promise.reject(err);
        }
        throw err;
      });
    // suppress unhandled rejection（speculative 失败不该抛到 process）
    rec.promise.catch(() => {});
  }

  /**
   * Final input 出来时调用。如果 speculation 命中且 input 完全匹配，返回 cached 结果；否则返回 null。
   */
  takeIfMatched(rec: SpecRecord, finalInput: any): MCPToolResult | null {
    if (!rec.resultForInput) return null;
    if (canonicalHash(rec.resultForInput.input) !== canonicalHash(finalInput)) return null;
    return rec.resultForInput.result;
  }

  getStats() {
    return { ...this.stats };
  }
}

// ── helpers

function isBalanced(s: string): boolean {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (const c of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
  }
  return depth === 0 && !inStr && s.length > 0;
}

function canonicalHash(v: any): string {
  return canonicalJSON(v);
}

function canonicalJSON(v: any): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
}
