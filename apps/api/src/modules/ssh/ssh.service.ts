import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Client, type ConnectConfig } from 'ssh2';
import { PrismaService } from '../../common/prisma.service';
import type { SshHost } from '@prisma/client';
import { CreateSshHostDto, UpdateSshHostDto } from './dto/ssh.dto';
import { openSecret, sealSecret } from './secret-box';

const CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
const MAX_EXEC_TIMEOUT_MS = 120_000;
const MAX_STDOUT = 100_000;
const MAX_STDERR = 20_000;
const MAX_COMMAND = 8_000;

export interface SshRunResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  host: string;
  truncated: boolean;
}

/**
 * SshService —— 租户登记远程主机(加密存口令/私钥)，Agent 的 ssh_run 工具在这些主机上跑命令。
 * 安全：仅允许公网主机(挡内网/回环 SSRF)；命令执行经 ssh_run 的 requiresApproval 人工确认；每次执行入审计表。
 */
@Injectable()
export class SshService {
  private readonly logger = new Logger(SshService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─────────────────────── CRUD ───────────────────────

  async list(tenantId: string) {
    const rows = await this.prisma.sshHost.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map(toPublic);
  }

  async create(tenantId: string, userId: string, dto: CreateSshHostDto) {
    assertHostAllowed(dto.host);
    const authType = dto.authType === 'key' ? 'key' : 'password';
    if (!dto.secret || !dto.secret.trim()) throw new BadRequestException('需要提供口令或私钥');
    const existing = await this.prisma.sshHost.findUnique({ where: { tenantId_alias: { tenantId, alias: dto.alias } } });
    if (existing) throw new BadRequestException(`已存在同别名主机 "${dto.alias}"`);

    const row = await this.prisma.sshHost.create({
      data: {
        tenantId,
        alias: dto.alias,
        host: dto.host,
        port: dto.port ?? 22,
        username: dto.username,
        authType,
        secretEnc: sealSecret(dto.secret),
        passphraseEnc: dto.passphrase ? sealSecret(dto.passphrase) : null,
        enabled: dto.enabled ?? true,
        createdBy: userId,
      },
    });
    return toPublic(row);
  }

  async update(tenantId: string, id: string, dto: UpdateSshHostDto) {
    await this.require(tenantId, id);
    if (dto.host) assertHostAllowed(dto.host);
    const row = await this.prisma.sshHost.update({
      where: { id },
      data: {
        alias: dto.alias ?? undefined,
        host: dto.host ?? undefined,
        port: dto.port ?? undefined,
        username: dto.username ?? undefined,
        authType: dto.authType ? (dto.authType === 'key' ? 'key' : 'password') : undefined,
        secretEnc: dto.secret ? sealSecret(dto.secret) : undefined,
        passphraseEnc: dto.passphrase === undefined ? undefined : dto.passphrase ? sealSecret(dto.passphrase) : null,
        enabled: dto.enabled ?? undefined,
      },
    });
    return toPublic(row);
  }

  async remove(tenantId: string, id: string) {
    await this.require(tenantId, id);
    await this.prisma.sshHost.delete({ where: { id } });
    return { deleted: true };
  }

  /** ssh_list_hosts 工具用：返回可用主机别名清单（不含任何密钥）。 */
  async listForTool(tenantId: string) {
    const rows = await this.prisma.sshHost.findMany({
      where: { tenantId, enabled: true },
      select: { alias: true, host: true, username: true, port: true },
      take: 100,
    });
    return rows.map((r) => ({ alias: r.alias, host: r.host, user: r.username, port: r.port }));
  }

  /** 仅做一次 TCP+SSH 握手验证连通性（不跑命令）。 */
  async testConnection(tenantId: string, id: string): Promise<{ ok: boolean; error?: string }> {
    const host = await this.require(tenantId, id);
    try {
      const conn = await this.connect(host);
      conn.end();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 300) };
    }
  }

  // ─────────────────────── Exec ───────────────────────

  /** 在指定别名主机上执行命令（Agent 的 ssh_run 调用）。 */
  async run(
    tenantId: string,
    alias: string,
    command: string,
    opts: { timeoutMs?: number } = {},
  ): Promise<SshRunResult> {
    if (!command || !command.trim()) throw new BadRequestException('command 不能为空');
    if (command.length > MAX_COMMAND) throw new BadRequestException(`command 过长（>${MAX_COMMAND} 字符）`);
    const host = await this.prisma.sshHost.findUnique({ where: { tenantId_alias: { tenantId, alias } } });
    if (!host || host.tenantId !== tenantId) throw new NotFoundException(`未找到 SSH 主机别名 "${alias}"`);
    if (!host.enabled) throw new ForbiddenException(`SSH 主机 "${alias}" 已禁用`);
    const timeoutMs = Math.max(1_000, Math.min(opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS));

    const startedAt = Date.now();
    let result: SshRunResult | null = null;
    let errorMessage: string | undefined;
    let conn: Client | null = null;
    try {
      conn = await this.connect(host);
      result = await this.exec(conn, command, timeoutMs, host.host);
    } catch (e: any) {
      errorMessage = String(e?.message ?? e).slice(0, 400);
    } finally {
      try { conn?.end(); } catch { /* noop */ }
    }
    const durationMs = Date.now() - startedAt;

    await this.prisma.sshCommandLog.create({
      data: {
        tenantId,
        hostId: host.id,
        command: command.slice(0, 2000),
        exitCode: result?.exitCode ?? null,
        ok: !!result?.ok,
        durationMs,
        error: errorMessage ?? null,
      },
    }).catch(() => {});
    await this.prisma.sshHost.update({ where: { id: host.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

    this.logger.log(`ssh_run tenant=${tenantId} alias=${alias} exit=${result?.exitCode ?? 'n/a'} ${durationMs}ms err=${errorMessage ?? '-'}`);
    if (!result) {
      return { ok: false, exitCode: null, stdout: '', stderr: errorMessage ?? 'connection failed', durationMs, host: host.host, truncated: false };
    }
    return { ...result, durationMs };
  }

  // ─────────────────────── ssh2 helpers ───────────────────────

  private connect(host: SshHost): Promise<Client> {
    assertHostAllowed(host.host);
    const secret = openSecret(host.secretEnc);
    const cfg: ConnectConfig = {
      host: host.host,
      port: host.port,
      username: host.username,
      readyTimeout: CONNECT_TIMEOUT_MS,
      // 不做 keyboard-interactive；密钥/口令二选一
    };
    if (host.authType === 'key') {
      cfg.privateKey = secret;
      if (host.passphraseEnc) cfg.passphrase = openSecret(host.passphraseEnc);
    } else {
      cfg.password = secret;
    }
    return new Promise<Client>((resolve, reject) => {
      const conn = new Client();
      const onErr = (e: Error) => reject(e);
      conn
        .once('ready', () => {
          conn.removeListener('error', onErr);
          resolve(conn);
        })
        .once('error', onErr)
        .connect(cfg);
    });
  }

  private exec(conn: Client, command: string, timeoutMs: number, hostName: string): Promise<SshRunResult> {
    return new Promise<SshRunResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let truncated = false;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, exitCode: null, stdout, stderr: stderr + `\n[执行超时 ${timeoutMs}ms，已中断]`, durationMs: 0, host: hostName, truncated });
        try { conn.end(); } catch { /* noop */ }
      }, timeoutMs);

      conn.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          return reject(err);
        }
        stream
          .on('close', (code: number | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok: code === 0, exitCode: code ?? null, stdout, stderr, durationMs: 0, host: hostName, truncated });
          })
          .on('data', (d: Buffer) => {
            if (stdout.length < MAX_STDOUT) stdout += d.toString('utf8');
            else truncated = true;
          });
        stream.stderr.on('data', (d: Buffer) => {
          if (stderr.length < MAX_STDERR) stderr += d.toString('utf8');
          else truncated = true;
        });
      });
    });
  }

  private async require(tenantId: string, id: string): Promise<SshHost> {
    const row = await this.prisma.sshHost.findUnique({ where: { id } });
    if (!row || row.tenantId !== tenantId) throw new NotFoundException('SSH 主机不存在');
    return row;
  }
}

function toPublic(row: SshHost) {
  return {
    id: row.id,
    alias: row.alias,
    host: row.host,
    port: row.port,
    username: row.username,
    authType: row.authType,
    enabled: row.enabled,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** SSH 目标必须是公网主机：挡 localhost / 内网 / 回环 / 链路本地（防 SSRF 打内部基础设施）。 */
function assertHostAllowed(host: string): void {
  const h = (host || '').toLowerCase().trim();
  if (!h) throw new BadRequestException('host 不能为空');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) {
    throw new BadRequestException(`host "${h}" 不被允许`);
  }
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = parseInt(v4[1], 10);
    const b = parseInt(v4[2], 10);
    const priv =
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127);
    if (priv) throw new BadRequestException(`host "${h}" 在内网/回环段，已拒绝（SSRF 防护）`);
  }
  if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    throw new BadRequestException(`host "${h}" 在内网/回环段，已拒绝（SSRF 防护）`);
  }
}
