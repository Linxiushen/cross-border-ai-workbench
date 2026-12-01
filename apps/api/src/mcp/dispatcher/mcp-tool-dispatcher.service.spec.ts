import { describe, expect, it } from 'vitest';
import { MCPToolDispatcherService } from './mcp-tool-dispatcher.service';
import { MCPTool, MCPToolContext, MCPToolResult } from '../mcp.types';

const tool = { definition: { name: 'test_lookup' } } as MCPTool;
const ctx = { tenantId: 'tenant-a', userId: 'user-a', conversationId: 'conversation-a' } as MCPToolContext;
const service = new MCPToolDispatcherService();
const dispatch = (result: MCPToolResult) => service.dispatch(tool, {}, ctx, async () => result);

describe('MCP tool provenance boundaries', () => {
  it('does not upgrade undeclared data to a verified live source or invent a timestamp', async () => {
    const result = await dispatch({ output: { count: 42 } });
    expect(result.provenance).toMatchObject({ source: 'unknown' });
    expect(result.provenance?.freshness).toBeUndefined();
    expect(JSON.parse(service.toLLMPayload({ output: { count: 42 } })).provenance.source).toBe('unknown');
  });

  it.each(['real', 'cached_real'] as const)('keeps the underlying update time unknown for %s data', async (source) => {
    const result = await dispatch({ output: { count: 42 }, provenance: { source } });
    expect(result.provenance).toEqual({ source });
  });

  it('accepts frozen results without mutating either the result or its source metadata', async () => {
    const provenance = Object.freeze({ source: 'real' as const });
    const original = Object.freeze({ output: { count: 42 }, provenance });
    const result = await dispatch(original);
    expect(result.provenance).toEqual({ source: 'real' });
    expect(original.provenance).toEqual({ source: 'real' });
    expect(result).not.toBe(original);
    expect(result.provenance).not.toBe(provenance);
  });

  it('does not attach a tag to a shared tool result or change explicitly declared provenance', async () => {
    const original = { output: { count: 42 } };
    const result = await dispatch(original);
    expect(original).not.toHaveProperty('provenance');
    expect(result.output).toBe(original.output);
    const declared = { source: 'estimated' as const, confidence: 0.4, note: 'Forecast, not an observation' };
    expect((await dispatch({ output: {}, provenance: declared })).provenance).toEqual(declared);
  });
});
