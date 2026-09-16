import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MCPTool, MCPToolDefinition } from './mcp.types';

@Injectable()
export class MCPRegistry {
  private readonly logger = new Logger(MCPRegistry.name);
  private readonly tools = new Map<string, MCPTool>();

  register(tool: MCPTool) {
    if (this.tools.has(tool.definition.name)) {
      this.logger.warn(`Tool ${tool.definition.name} already registered, overwriting`);
    }
    this.tools.set(tool.definition.name, tool);
    this.logger.log(`Registered MCP tool: ${tool.definition.name}`);
  }

  get(name: string): MCPTool {
    const t = this.tools.get(name);
    if (!t) throw new NotFoundException(`MCP tool not found: ${name}`);
    return t;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): MCPToolDefinition[] {
    return Array.from(this.tools.values()).map((t) => t.definition);
  }

  /** 输出 Anthropic Messages API 兼容的 tools 数组 */
  toAnthropicTools() {
    return this.list().map((d) => ({
      name: d.name,
      description: d.description,
      input_schema: d.input_schema,
    }));
  }
}
