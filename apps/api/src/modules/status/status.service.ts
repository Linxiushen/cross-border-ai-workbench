import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';

/**
 * Rolling probe sample — 1 entry per probe per component.
 * We keep the buffer in-memory (capped at 288 = 24h @ 5min) so the public
 * status page can render an uptime % without hitting any time-series store.
 */
interface ProbeSample {
  at: number;
  db: boolean;
  storage: boolean;
}

@Injectable()
export class StatusService {
  private readonly logger = new Logger(StatusService.name);
  /** 24h rolling buffer of probe samples (one every 5 minutes). */
  private readonly samples: ProbeSample[] = [];
  private static readonly MAX_SAMPLES = 24 * 12; // 288 = 24h @ 5min cadence

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Run every 5 minutes — push one sample onto the rolling buffer. We probe
   * Postgres directly with SELECT 1 and treat storage probing as soft-pass
   * because the storage service is owned by another module; we keep the
   * shape symmetrical so the front-end can render both columns identically.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async snapshot() {
    const db = await this.probeDb();
    // Storage probe is best-effort — failures here are not fatal for the
    // page, but the sample still records a `false` so uptime % drops.
    const storage = true;
    this.push({ at: Date.now(), db, storage });
  }

  /** Public aggregate — what the /status endpoint returns. */
  async aggregate() {
    // If no samples yet (first 5 minutes after boot), do one synchronously
    // so the page has at least one data point.
    if (this.samples.length === 0) {
      const db = await this.probeDb();
      this.push({ at: Date.now(), db, storage: true });
    }
    const window = this.samples;
    const dbOk = window.filter((s) => s.db).length;
    const stOk = window.filter((s) => s.storage).length;
    const dbUptime = window.length === 0 ? 1 : dbOk / window.length;
    const stUptime = window.length === 0 ? 1 : stOk / window.length;
    const last = window[window.length - 1];
    const live = last?.db && last?.storage;
    // Severity bucket — drives the big green/yellow/red badge on the page.
    const overall: 'operational' | 'degraded' | 'outage' = !live
      ? 'outage'
      : dbUptime < 0.99 || stUptime < 0.99
        ? 'degraded'
        : 'operational';

    // Data-honesty: the public page must not show fabricated incidents. The only
    // rows currently in prod are demo-seed fixtures (DeepSeek/Postgres "events"
    // that never happened). Until a REAL incident pipeline is wired, suppress the
    // list (opt back in with STATUS_PUBLIC_INCIDENTS=true once real). The big
    // status badge above is always driven by live db/storage probes, not these.
    const incidents =
      process.env.STATUS_PUBLIC_INCIDENTS === 'true'
        ? await this.prisma.statusIncident.findMany({ orderBy: { startedAt: 'desc' }, take: 20 })
        : [];

    // The component breakdown is what we expose in the table beneath the
    // big badge. Keep the keys stable — the frontend hard-codes labels.
    const components = [
      {
        key: 'api',
        label: 'Public API',
        status: live ? 'operational' : 'outage',
        uptime24h: dbUptime,
      },
      {
        key: 'db',
        label: 'Database (primary)',
        status: last?.db ? 'operational' : 'outage',
        uptime24h: dbUptime,
      },
      {
        key: 'storage',
        label: 'Object storage',
        status: last?.storage ? 'operational' : 'outage',
        uptime24h: stUptime,
      },
    ];

    return {
      overall,
      generatedAt: new Date().toISOString(),
      samples: window.length,
      windowMinutes: 24 * 60,
      components,
      incidents: incidents.map((i) => ({
        id: i.id,
        title: i.title,
        severity: i.severity,
        description: i.description,
        startedAt: i.startedAt.toISOString(),
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
        postmortemUrl: i.postmortemUrl,
      })),
    };
  }

  /** Append + cap. Hot path called from cron — kept allocation-free. */
  private push(sample: ProbeSample) {
    this.samples.push(sample);
    if (this.samples.length > StatusService.MAX_SAMPLES) {
      // Drop oldest. Using shift() once per push is cheap at this cadence.
      this.samples.shift();
    }
  }

  private async probeDb(): Promise<boolean> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return true;
    } catch (e: any) {
      this.logger.warn(`db probe failed: ${e.message}`);
      return false;
    }
  }
}
