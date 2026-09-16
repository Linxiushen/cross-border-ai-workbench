import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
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
  constructor(
    private readonly prisma: PrismaService,
    private readonly replicas: ReplicaPrismaService,
    private readonly storage: StorageService,
    private readonly registry: MCPRegistry,
  ) {}

  @Get()
  async check() {
    const [db, s3] = await Promise.all([this.probeDb(), this.probeStorage()]);
    const ok = db.ok && s3.ok;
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
  async ready() {
    const [db, s3] = await Promise.all([this.probeDb(), this.probeStorage()]);
    return { ready: db.ok && s3.ok, db, storage: s3 };
  }

  private async probeDb(): Promise<ProbeResult> {
    const t0 = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - t0, detail: e.message };
    }
  }

  private async probeStorage(): Promise<ProbeResult> {
    const t0 = Date.now();
    try {
      const r = await this.storage.headObject('__health_probe__');
      return { ok: true, latencyMs: Date.now() - t0, detail: r ? 'probe_exists' : 'bucket_reachable' };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - t0, detail: e.message };
    }
  }
}