import { Module } from '@nestjs/common';
import { SshController } from './ssh.controller';
import { SshService } from './ssh.service';

/**
 * SshModule —— 远程主机登记 + SSH 命令执行。
 * 导出 SshService 供 MCP 的 ssh_run / ssh_list_hosts 工具注入。
 */
@Module({
  controllers: [SshController],
  providers: [SshService],
  exports: [SshService],
})
export class SshModule {}
