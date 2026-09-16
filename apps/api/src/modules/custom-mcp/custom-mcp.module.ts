import { Module } from '@nestjs/common';
import { CustomMcpController } from './custom-mcp.controller';
import { CustomMcpService } from './custom-mcp.service';

/**
 * CustomMcpModule — tenant-registered HTTP endpoints surfaced as MCP-style tools.
 *
 * PrismaService 由 @Global() PrismaModule 提供，所以这里只需要把
 * controller / service 暴露出去。AgentRuntime 后续可以注入 CustomMcpService
 * 来把这些工具拼进单次会话的工具列表（暂未接入，留接口）。
 */
@Module({
  controllers: [CustomMcpController],
  providers: [CustomMcpService],
  exports: [CustomMcpService],
})
export class CustomMcpModule {}
