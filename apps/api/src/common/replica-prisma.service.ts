import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

interface ReplicaConfig {
  region: 'cn' | 'us' | 'eu';
  url: string;
  client?: PrismaClient;
  /** lag check 上次成功时间 */
  lastHealthOk?: number;
  healthy: boolean;
}

/**
 * ReplicaPrismaService — 多区域读副本路由
 *
 * 配置:
 *   DATABASE_URL                  主库（写 + cn 区域读 fallback）
 *   DATABASE_URL_READ_US          美洲读副本（可选）
 *   DATABASE_URL_READ_EU          欧洲读副本（可选）
 *
 * 用法:
 *   const tenant = await prisma.tenant.findUnique(...)   // → 主库
 *   const list = await replicas.forTenant(tenantId).user.findMany(...)  // → 按 tenant.region 选副本
 *
 * 设计要点:
 *   - 30 秒一次健康检查（SELECT 1）+ 失败 fallback 到主库
 *   - 只读副本，所有写操作禁止
 *   - 适合：analytics dashboard / large list / 大批量 audit log 查询
 *   - 不适合：刚 commit 立即读（lag 可能 100ms-2s）
 *
 * 本实现：在 Mock/Dev 环境下 fallback 全部走主库。生产部署再加 read replicas。
 */
@Injectable()
export class ReplicaPrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReplicaPrismaService.name);
  private readonly replicas = new Map<string, ReplicaConfig>();
  private healthInterval?: NodeJS.Timeout;
  private master?: PrismaClient;

  async onModuleInit() {
    this.master = new PrismaClient();
    const map: Array<['cn' | 'us' | 'eu', string | undefined]> = [
      ['us', process.env.DATABASE_URL_READ_US],
      ['eu', process.env.DATABASE_URL_READ_EU],
    ];
    for (const [region, url] of map) {
      if (!url) continue;
      const client = new PrismaClient({ datasources: { db: { url } } });
      this.replicas.set(region, { region, url, client, healthy: true });
      this.logger.log(`Registered read replica: ${region}`);
    }
    if (this.replicas.size > 0) {
      this.healthInterval = setInterval(() => this.checkHealth(), 30_000);
      await this.checkHealth();
    } else {
      this.logger.log('No read replicas configured — all reads go to master.');
    }
  }

  async onModuleDestroy() {
    if (this.healthInterval) clearInterval(this.healthInterval);
    for (const r of this.replicas.values()) await r.client?.$disconnect().catch(() => {});
    await this.master?.$disconnect().catch(() => {});
  }

  /** 按 tenant region 选最近的健康副本，否则回退到主库 */
  forTenant(region?: 'cn' | 'us' | 'eu' | null): PrismaClient {
    if (!region || region === 'cn') return this.master!;
    const replica = this.replicas.get(region);
    if (replica?.healthy && replica.client) return replica.client;
    // 异常 fallback
    this.logger.debug(`Replica ${region} unhealthy or missing — falling back to master`);
    return this.master!;
  }

  /** 显式拿主库（写或强一致读） */
  primary(): PrismaClient {
    return this.master!;
  }

  status() {
    return {
      master: { connected: !!this.master },
      replicas: Array.from(this.replicas.values()).map((r) => ({
        region: r.region,
        healthy: r.healthy,
        lastHealthOk: r.lastHealthOk,
      })),
    };
  }

  private async checkHealth() {
    for (const r of this.replicas.values()) {
      try {
        await r.client!.$queryRaw`SELECT 1`;
        r.healthy = true;
        r.lastHealthOk = Date.now();
      } catch (e: any) {
        if (r.healthy) this.logger.warn(`Replica ${r.region} unhealthy: ${e.message}`);
        r.healthy = false;
      }
    }
  }
}
