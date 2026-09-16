import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { SshService } from './ssh.service';
import { CreateSshHostDto, UpdateSshHostDto } from './dto/ssh.dto';

/**
 * SSH 主机管理。登记的主机可被聊天 Agent 的 ssh_run 工具使用（执行需人工确认）。
 * tenantId 取自 JWT；任何接口都不回传密钥。
 */
@ApiTags('ssh')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('ssh/hosts')
export class SshController {
  constructor(private readonly svc: SshService) {}

  @Get()
  @ApiOperation({ summary: '列出已登记的 SSH 主机（不含密钥）' })
  list(@CurrentUser() user: AuthUser) {
    return this.svc.list(user.tenantId);
  }

  @Post()
  @ApiOperation({ summary: '登记一台 SSH 主机（口令/私钥加密存储）' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSshHostDto) {
    return this.svc.create(user.tenantId, user.userId, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: '更新主机（不传 secret 则保留原密钥）' })
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateSshHostDto) {
    return this.svc.update(user.tenantId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除主机' })
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.remove(user.tenantId, id);
  }

  @Post(':id/test')
  @ApiOperation({ summary: '测试连通性（仅握手，不执行命令）' })
  test(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.testConnection(user.tenantId, id);
  }
}
