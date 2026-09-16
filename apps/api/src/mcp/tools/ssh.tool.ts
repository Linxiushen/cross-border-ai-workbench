import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { SshService } from '../../modules/ssh/ssh.service';

/**
 * SSH 子工具 —— 让聊天 Agent 在用户**预先登记**的远程主机上跑命令。
 *
 * 安全红线：
 *   - 只能跑在已登记主机(按别名)，凭据加密存库，主机限公网(挡内网 SSRF)；
 *   - ssh_run 标 requiresApproval=true → runtime 会先弹人工确认再执行(HITL)；
 *   - 每次执行写审计表(ssh_command_log)。
 */

@Injectable()
export class SshRunTool implements MCPTool {
  constructor(private readonly ssh: SshService) {}
  readonly definition: MCPToolDefinition = {
    name: 'ssh_run',
    description:
      '在用户已登记的远程主机上执行一条 shell 命令（按主机别名）。⚠️ 会真实操作服务器，**执行前需用户人工确认**。' +
      '先用 ssh_list_hosts 查可用别名。返回 stdout/stderr/退出码。命令应幂等、明确；破坏性操作务必先向用户说明。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'medium',
    requiresApproval: true,
    input_schema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: '已登记主机的别名（见 ssh_list_hosts）' },
        command: { type: 'string', description: '要执行的 shell 命令' },
        timeoutSec: { type: 'number', description: '超时秒数，默认 60，最大 120' },
      },
      required: ['host', 'command'],
    },
    estimateCredits: () => 10,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const r = await this.ssh.run(ctx.tenantId, String(input.host), String(input.command), {
      timeoutMs: input.timeoutSec ? Math.round(Number(input.timeoutSec) * 1000) : undefined,
    });
    // 连接/执行失败时 exitCode 为 null 且 ok=false —— 主机上什么都没跑。
    // 此时既不能声称"实际执行的命令输出"，也不该计费（与对等的真实执行工具一致）。
    const ranOnHost = r.exitCode !== null;
    return {
      output: {
        ok: r.ok,
        exitCode: r.exitCode,
        host: r.host,
        stdout: r.stdout,
        stderr: r.stderr,
        durationMs: r.durationMs,
        ...(r.truncated ? { truncated: true } : {}),
      },
      creditsCharged: ranOnHost ? 10 : 0,
      provenance: {
        source: 'real',
        freshness: new Date().toISOString(),
        note: ranOnHost
          ? `在远程主机 ${r.host} 实际执行的命令输出（退出码 ${r.exitCode}）。`
          : `连接/执行远程主机 ${r.host} 失败，命令未执行、无任何输出（${r.stderr || 'connection failed'}）。`,
      },
    };
  }
}

@Injectable()
export class SshListHostsTool implements MCPTool {
  constructor(private readonly ssh: SshService) {}
  readonly definition: MCPToolDefinition = {
    name: 'ssh_list_hosts',
    description: '列出当前账号已登记、可用于 ssh_run 的远程主机别名（不含任何密钥）。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: { type: 'object', properties: {} },
    estimateCredits: () => 1,
  };

  async execute(_input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const hosts = await this.ssh.listForTool(ctx.tenantId);
    return {
      output: { count: hosts.length, hosts },
      creditsCharged: 1,
      provenance: { source: 'real', freshness: new Date().toISOString(), note: '数据库登记的 SSH 主机别名。' },
    };
  }
}

export const SSH_TOOLS = [SshRunTool, SshListHostsTool] as const;
