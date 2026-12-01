import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { CustomMcpService } from './custom-mcp.service';
import {
  CreateCustomMcpToolDto,
  InvokeCustomMcpDto,
  ListCallsQueryDto,
  ListCustomMcpQueryDto,
  UpdateCustomMcpToolDto,
} from './dto/custom-mcp.dto';

/**
 * Custom MCP Tool 接口 — 让租户把自己的 HTTP 端点注册成 MCP 风格的工具。
 *
 * 所有端点都 JwtAuthGuard + tenant-scoped；不暴露任何跨租户视图。
 *
 * 路由顺序细节:
 *   - GET /custom-mcp/:id/calls 这种带额外段的路由，因为它跟 /:id 同前缀，
 *     必须声明在 GET /:id 之前。Nest 的 path 匹配按声明顺序 fallback，
 *     声明反了会被 /:id 抢走，导致 "tool not found" 错误。
 */
@ApiTags('custom-mcp')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('custom-mcp')
export class CustomMcpController {
  constructor(private readonly customMcp: CustomMcpService) {}

  @Get()
  @ApiOperation({ summary: '列出本租户全部自定义 HTTP 工具（非 MCP 协议）' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListCustomMcpQueryDto) {
    return this.customMcp.list(user.tenantId, query);
  }

  @Post()
  @ApiOperation({ summary: '注册一个自定义 HTTP 工具' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCustomMcpToolDto) {
    return this.customMcp.create(user.tenantId, user.userId, dto);
  }

  // ── 带段子路由必须在 `:id` 之前声明，避免被 `:id` 抢匹配 ──

  @Get(':id/calls')
  @ApiOperation({ summary: '最近调用历史（默认 50 条）' })
  listCalls(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ListCallsQueryDto,
  ) {
    return this.customMcp.listCalls(user.tenantId, id, query);
  }

  @Post(':id/invoke')
  @ApiOperation({ summary: '调用一个自定义工具（30s 超时，记录调用历史）' })
  invoke(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: InvokeCustomMcpDto,
  ) {
    return this.customMcp.invoke(user.tenantId, id, dto.input ?? {});
  }

  @Get(':id')
  @ApiOperation({ summary: '取单个自定义工具明细' })
  get(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.customMcp.get(user.tenantId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: '更新自定义工具' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCustomMcpToolDto,
  ) {
    return this.customMcp.update(user.tenantId, id, user.userId, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除自定义工具（含调用历史，级联）' })
  remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.customMcp.remove(user.tenantId, id, user.userId);
  }
}
