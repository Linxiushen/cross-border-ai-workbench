import { Module } from '@nestjs/common';
import { McpCatalogController, McpClientController } from './mcp-client.controller';
import { McpClientService } from './mcp-client.service';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';

/**
 * McpClientModule —— 外部 MCP server 连接(MCP 客户端)。
 * PrismaService 全局可注入。导出 McpClientService 供 DynamicToolsService 把远端工具并进 Agent。
 */
@Module({
  imports: [ModelGatewayModule],
  controllers: [McpCatalogController, McpClientController],
  providers: [McpClientService, GatewaySecretsService],
  exports: [McpClientService],
})
export class McpClientModule {}
