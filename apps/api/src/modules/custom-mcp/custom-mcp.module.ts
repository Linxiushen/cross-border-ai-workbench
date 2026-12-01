import { Module } from '@nestjs/common';
import { CustomMcpController } from './custom-mcp.controller';
import { CustomMcpService } from './custom-mcp.service';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';

/**
 * CustomMcpModule — tenant-registered HTTP endpoints surfaced as MCP-style tools.
 *
 * HTTP endpoints are adapted into Agent tools by DynamicToolsService.
 * This is independent from MCP Streamable HTTP discovery in McpClientModule.
 */
@Module({
  imports: [ModelGatewayModule],
  controllers: [CustomMcpController],
  providers: [CustomMcpService, GatewaySecretsService],
  exports: [CustomMcpService],
})
export class CustomMcpModule {}
