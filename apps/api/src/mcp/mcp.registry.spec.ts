import { describe, it, expect } from 'vitest';
import { MCPRegistry } from './mcp.registry';
import type { MCPTool } from './mcp.types';

describe('MCPRegistry', () => {
  const fakeTool = (name: string): MCPTool => ({
    definition: {
      name,
      description: `test ${name}`,
      input_schema: { type: 'object', properties: {} },
    },
    execute: async () => ({ output: { ok: true } }),
  });

  it('registers + retrieves tools', () => {
    const reg = new MCPRegistry();
    reg.register(fakeTool('foo'));
    expect(reg.has('foo')).toBe(true);
    expect(reg.get('foo').definition.name).toBe('foo');
  });

  it('lists definitions in registration order', () => {
    const reg = new MCPRegistry();
    reg.register(fakeTool('a'));
    reg.register(fakeTool('b'));
    expect(reg.list().map((d) => d.name)).toEqual(['a', 'b']);
  });

  it('toAnthropicTools strips runtime-only fields', () => {
    const reg = new MCPRegistry();
    reg.register(fakeTool('foo'));
    const t = reg.toAnthropicTools()[0] as any;
    expect(t).toEqual({
      name: 'foo',
      description: 'test foo',
      input_schema: { type: 'object', properties: {} },
    });
  });

  it('throws on unknown tool', () => {
    const reg = new MCPRegistry();
    expect(() => reg.get('nope')).toThrow();
  });
});
