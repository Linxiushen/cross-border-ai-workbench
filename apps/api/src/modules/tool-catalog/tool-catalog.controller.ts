import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ToolCatalogService } from './tool-catalog.service';
import { InvokeToolDto, ListToolsQueryDto } from './dto/tool-catalog.dto';

/**
 * Tool Catalog + Debugger 接口。
 *
 * - GET  /v1/tools/catalog   —— 任意已登录用户都可浏览（只读，无副作用）
 * - GET  /v1/tools/catalog/:name —— 取单个工具明细（用于 Dialog 打开时获取最新 schema）
 * - POST /v1/tools/invoke    —— **owner/admin only**，因为这是 "运行任意工具" 的入口
 *                              真正执行时 tenantId/userId 取自 JWT，外部输入无法越权
 */
@ApiTags('tool-catalog')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('tools')
export class ToolCatalogController {
  constructor(private readonly catalog: ToolCatalogService) {}

  @Get('catalog')
  @ApiOperation({ summary: '分页列出 MCPRegistry 注册的所有工具（含类别 facet）' })
  list(@Query() query: ListToolsQueryDto) {
    return this.catalog.list(query);
  }

  @Get('catalog/:name')
  @ApiOperation({ summary: '获取单个工具的最新 definition（含 input_schema）' })
  get(@Param('name') name: string) {
    return this.catalog.get(name);
  }

  @Post('invoke')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: '运行一个已注册的工具（admin/owner 调试用，租户从 JWT 取）' })
  invoke(@CurrentUser() user: AuthUser, @Body() dto: InvokeToolDto) {
    return this.catalog.invoke(dto.name, dto.input ?? {}, user.tenantId, user.userId);
  }
}
