import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from './common/prisma.service';
import { ReplicaPrismaService } from './common/replica-prisma.service';
import { StorageService } from './modules/storage/storage.service';
import { MCPRegistry } from './mcp/mcp.registry';

interface ProbeResult {
  ok: boolean;
  latencyMs?: number;
  detail?: string;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  private readonly pendingProbes = new Map<string, Promise<ProbeResult>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly replicas: ReplicaPrismaService,
    private readonly storage: StorageService,
    private readonly registry: MCPRegistry,
  ) {}

  @Get()
  async check(@Res({ passthrough: true }) response: Response) {
    const [db, s3] = await Promise.all([this.probeDb(), this.probeStorage()]);
    const ok = db.ok && s3.ok;
    response.status(ok ? 200 : 503);
    return {
      status: ok ? 'ok' : 'degraded',
      version: process.env.npm_package_version ?? '0.1.0',
      uptime_s: Math.floor(process.uptime()),
      checks: {
        db,
        storage: s3,
        mcp_tools: { ok: true, count: this.registry.list().length },
        replicas: this.replicas.status(),
      },
    };
  }

  @Get('live')
  live() {
    return { status: 'live' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response) {
    const [db, s3] = await Promise.all([this.probeDb(), this.probeStorage()]);
    response.status(db.ok && s3.ok ? 200 : 503);
    return { ready: db.ok && s3.ok, db, storage: s3 };
  }

  private probeDb(): Promise<ProbeResult> {
    return this.probe('db', async () => { await this.prisma.$queryRaw`SELECT 1`; });
  }

  private probeStorage(): Promise<ProbeResult> {
    return this.probe('storage', async (signal) => { await this.storage.checkBucket(signal); });
  }

  /** Bound the HTTP probe without accumulating queries when a dependency hangs. */
  private async probe(name: string, action: (signal: AbortSignal) => Promise<void>): Promise<ProbeResult> {
    const t0 = Date.now();
    let pending = this.pendingProbes.get(name);
    if (!pending) {
      pending = Promise.resolve().then(() => action(AbortSignal.timeout(2_500))).then(
        () => ({ ok: true, latencyMs: Date.now() - t0 }),
        () => ({ ok: false, latencyMs: Date.now() - t0, detail: 'unavailable' }),
      );
      this.pendingProbes.set(name, pending);
      const current = pending;
      void pending.then(() => { if (this.pendingProbes.get(name) === current) this.pendingProbes.delete(name); });
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([pending, new Promise<ProbeResult>(resolve => {
        timer = setTimeout(() => resolve({ ok: false, latencyMs: Date.now() - t0, detail: 'timeout' }), 2_500);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }
}
