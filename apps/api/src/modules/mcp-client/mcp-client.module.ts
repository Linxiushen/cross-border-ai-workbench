import { Module } from '@nestjs/common';
import { McpClientController } from './mcp-client.controller';
import { McpClientService } from './mcp-client.service';

/**
 * McpClientModule —— 外部 MCP server 连接(MCP 客户端)。
 * PrismaService 全局可注入。导出 McpClientService 供 DynamicToolsService 把远端工具并进 Agent。
 */
@Module({
  controllers: [McpClientController],
  providers: [McpClientService],
  exports: [McpClientService],
})
export class McpClientModule {}
