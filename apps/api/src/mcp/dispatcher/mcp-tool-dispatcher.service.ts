import { Injectable, Logger } from '@nestjs/common';
import {
  MCPTool,
  MCPToolContext,
  MCPToolResult,
  ProvenanceTag,
} from '../mcp.types';

export const undeclaredToolProvenance = (): ProvenanceTag => ({
  source: 'unknown',
  note: 'tool did not declare data provenance; source and freshness are unverified',
});

/**
 * MCPToolDispatcher — wraps tool execution to guarantee that every result
 * carries a `provenance` tag that is BOTH:
 *   1. Surfaced on the SSE `tool_result` event (for the UI to render a
 *      DataProvenanceBadge / cream-ink-orange chip), AND
 *   2. Injected into the JSON content sent back to the LLM as the
 *      tool_result block, so the grounding-aware system prompt can read
 *      `provenance.source` before quoting any number.
 *
 * Tools that don't self-declare provenance remain unverified. Dispatch time
 * is not the underlying data's acquisition time, so no timestamp is invented.
 *
 * The wrapped envelope shape (sent to the LLM) is:
 *   { data: <original output>, provenance: { source, freshness?, ... } }
 *
 * The envelope never upgrades a missing declaration into a real data source.
 */
@Injectable()
export class MCPToolDispatcherService {
  private readonly logger = new Logger(MCPToolDispatcherService.name);

  /**
   * Execute a tool and ensure the result carries a provenance tag.
   * Cache wrapping (ToolCacheService) and recovery happens in the runtime
   * around this call — this layer only normalises shape.
   */
  async dispatch(
    tool: MCPTool,
    input: any,
    ctx: MCPToolContext,
    exec: () => Promise<MCPToolResult & { _cacheHit?: boolean }>,
  ): Promise<MCPToolResult & { _cacheHit?: boolean }> {
    const original = await exec();
    // A tool/cache may share or freeze its result. Normalize into a new
    // envelope rather than modifying that result or its nested metadata.
    const r = { ...original, provenance: original.provenance ? { ...original.provenance } : undeclaredToolProvenance() };
    // Log so ops can spot tools that ship without a tag once the rollout
    // settles. (Sampled to avoid log noise.)
    if (Math.random() < 0.02) {
      this.logger.debug(
        `dispatch tool=${tool.definition.name} provenance=${r.provenance.source}`,
      );
    }
    return r;
  }

  /**
   * Serialise the result into the JSON string the runtime hands to the LLM
   * as the `tool_result` content. Wraps the original `output` under a `data`
   * key and exposes provenance at the top level — this is the exact shape
   * the system prompt's "Data Trust Protocol" section instructs the model
   * to read.
   *
   * If the tool already returned a top-level `provenance` field inside
   * `output` we still hoist the envelope-level one (the explicit MCPToolResult
   * field wins) so the LLM never sees a contradictory shape.
   */
  toLLMPayload(result: MCPToolResult): string {
    const provenance = result.provenance ?? undeclaredToolProvenance();
    return JSON.stringify({
      data: result.output,
      provenance,
    });
  }
}
