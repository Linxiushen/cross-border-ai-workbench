import { Injectable, Logger } from '@nestjs/common';
import {
  MCPTool,
  MCPToolContext,
  MCPToolResult,
  ProvenanceTag,
} from '../mcp.types';

/**
 * MCPToolDispatcher — wraps tool execution to guarantee that every result
 * carries a `provenance` tag that is BOTH:
 *   1. Surfaced on the SSE `tool_result` event (for the UI to render a
 *      DataProvenanceBadge / cream-ink-orange chip), AND
 *   2. Injected into the JSON content sent back to the LLM as the
 *      tool_result block, so the grounding-aware system prompt can read
 *      `provenance.source` before quoting any number.
 *
 * Tools that don't self-declare provenance are conservatively treated as
 * 'real' (their authors must opt-in to flag synthesis). We deliberately do
 * NOT auto-detect synthesis — false negatives are worse than false positives:
 * a tool labeled real that's actually synthetic causes confident fabrication;
 * a tool labeled synthetic that's actually real just makes the LLM hedge.
 *
 * The wrapped envelope shape (sent to the LLM) is:
 *   { data: <original output>, provenance: { source, freshness?, ... } }
 *
 * Tools that previously returned `{ output: { foo: 1 } }` now get the LLM
 * to see `{ data: { foo: 1 }, provenance: { source: 'real', freshness: ... } }`
 * which is unambiguous to read at any temperature.
 */
@Injectable()
export class MCPToolDispatcherService {
  private readonly logger = new Logger(MCPToolDispatcherService.name);

  /**
   * Default provenance when a tool returns no explicit tag. Conservatively
   * tagged 'real' — opting-in to 'synthetic' is the tool author's job.
   */
  private defaultProvenance(): ProvenanceTag {
    return {
      source: 'real',
      freshness: new Date().toISOString(),
      note: 'tool did not declare provenance; assumed real',
    };
  }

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
    const r = await exec();
    if (!r.provenance) {
      r.provenance = this.defaultProvenance();
    } else {
      // Backfill freshness for real/cached_real when the tool forgot to set it
      if (
        (r.provenance.source === 'real' || r.provenance.source === 'cached_real') &&
        !r.provenance.freshness
      ) {
        r.provenance.freshness = new Date().toISOString();
      }
    }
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
    const provenance = result.provenance ?? this.defaultProvenance();
    return JSON.stringify({
      data: result.output,
      provenance,
    });
  }
}
