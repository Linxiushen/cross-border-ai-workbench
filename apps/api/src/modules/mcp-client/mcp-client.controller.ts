import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { McpClientService } from './mcp-client.service';
import { CreateMcpServerDto, UpdateMcpServerDto } from './dto/mcp-client.dto';
import { MCP_CATALOG } from './catalog';

@ApiTags('mcp-client')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('mcp-client')
export class McpCatalogController {
  @Get('catalog')
  catalog() { return MCP_CATALOG; }
}

/**
 * 外部 MCP server 连接管理。注册的连接里 enabled 的工具会自动并进聊天 Agent 的工具集。
 * tenantId 取自 JWT。
 */
@ApiTags('mcp-client')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('mcp-client/servers')
export class McpClientController {
  constructor(private readonly svc: McpClientService) {}

  @Get()
  @ApiOperation({ summary: '列出已注册的外部 MCP server 连接' })
  list(@CurrentUser() user: AuthUser) {
    return this.svc.list(user.tenantId);
  }

  @Post()
  @ApiOperation({ summary: '注册一个外部 MCP server（创建后会自动连一次并缓存工具清单）' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateMcpServerDto) {
    return this.svc.create(user.tenantId, user.userId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: '连接详情（含缓存的工具清单与状态）' })
  get(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.get(user.tenantId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: '更新连接（URL/鉴权/启用状态等）' })
  update(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateMcpServerDto) {
    return this.svc.update(user.tenantId, id, user.userId, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除连接' })
  remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.remove(user.tenantId, id, user.userId);
  }

  @Post(':id/test')
  @ApiOperation({ summary: '测试连接 + 刷新工具清单缓存' })
  test(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.refresh(user.tenantId, id);
  }

  @Get(':id/tools')
  tools(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.tools(user.tenantId, id);
  }
}
