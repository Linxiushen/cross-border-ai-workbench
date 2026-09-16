import { Injectable, Logger, NotFoundException, OnModuleDestroy, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { AlertService } from '../alert/alert.service';

interface BufferedExposure {
  flagId: string;
  tenantId: string | null;
  userId: string | null;
  variant: string;
  context: Record<string, any>;
  createdAt: Date;
}

const BUFFER_MAX_SIZE = 500;     // 满 500 条立刻 flush
const BUFFER_FLUSH_MS = 2_000;   // 或每 2 秒 flush 一次
const BUFFER_MAX_BATCH = 200;    // createMany 单批最多 200 行（避免 statement_size_limit）

export type EvaluateSubject = {
  tenantId?: string;
  userId?: string;
  plan?: string;
  context?: Record<string, any>;
};

export type EvaluateResult = {
  enabled: boolean;
  variant: string; // "on" | "off" | one of flag.variants
  reason: 'forced_on' | 'forced_off' | 'targeted' | 'rollout' | 'rollout_excluded' | 'missing';
  flagKey: string;
};

/**
 * FeatureFlagService
 *
 * 设计目标:
 *   - 评估是确定性的：同一个 (subject, flag) 永远得到同一个 variant，无 sticky-bucket 表
 *   - 评估是极快的：(1) 内存缓存 30s，(2) 单条 PG 查询，(3) 纯 CPU bucket
 *   - 支持三种模式：boolean (on/off) / percentage rollout / A/B (multi-variant)
 *   - 曝光埋点采样写入，避免每次 evaluate 都 INSERT 一次
 *
 * 桶分配算法:
 *   bucket = FNV1a("<salt>:<flagKey>:<subject>") % 10000  → 0..9999
 *   rollout: bucket < rolloutPct * 100  → enabled
 *   variants: 把 0..9999 等分 N 份，落在第 i 份就是 variants[i]
 *
 * 为什么 FNV-1a:
 *   - 比 MD5/SHA 快 ~50x（不需要密码学强度）
 *   - 32-bit 足够 — 10000 桶冲突无影响
 *   - 比 % 直接取模均匀（hash 后再取模）
 */
@Injectable()
export class FeatureFlagService implements OnModuleDestroy {
  private readonly logger = new Logger(FeatureFlagService.name);
  // (tenantId|'global') + ':' + flagKey  →  flag row（null = miss）
  private cache = new Map<string, { row: any; expiresAt: number }>();
  private readonly cacheTtlMs = 30_000;
  // exposure sampling rate (1 = log every call, 0.1 = 10%)
  private exposureSample = 0.1;

  // 异步 buffer：所有曝光先入内存队列，定时/满批后用 createMany 一次刷库
  // 高 QPS 下把 N 次 INSERT 合成一条 INSERT VALUES (...),(...) 写入，省 99% 网络 + 锁开销
  private exposureBuffer: BufferedExposure[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;
  private dropped = 0; // buffer 因背压被丢的曝光数（指标用）
  // 背压告警节流：每 5 分钟最多发一条 (dedupeKey 也会做 24h 静默，但这里多挡一层)
  private lastBackpressureAlertAt = 0;
  private readonly BACKPRESSURE_ALERT_THROTTLE_MS = 5 * 60_000;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly alerts?: AlertService,
  ) {}

  async onModuleDestroy() {
    // 进程退出前把 buffer 里的全部刷掉
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.exposureBuffer.length) await this.flushBuffer().catch(() => {});
  }

  /**
   * 评估一个 flag。
   * 优先级: status=off → off / status=on → on / targeting 命中 → on / rollout 桶判断
   */
  async evaluate(key: string, subject: EvaluateSubject): Promise<EvaluateResult> {
    const row = await this.load(key, subject.tenantId);
    if (!row) {
      return { enabled: false, variant: 'off', reason: 'missing', flagKey: key };
    }

    if (row.status === 'off') {
      return { enabled: false, variant: 'off', reason: 'forced_off', flagKey: key };
    }
    if (row.status === 'on') {
      const v = this.pickVariant(row, subject);
      return { enabled: true, variant: v, reason: 'forced_on', flagKey: key };
    }

    // status === 'rollout'
    const targeting = (row.targeting ?? {}) as {
      tenantIds?: string[];
      userIds?: string[];
      plans?: string[];
    };
    const targeted =
      (subject.tenantId && targeting.tenantIds?.includes(subject.tenantId)) ||
      (subject.userId && targeting.userIds?.includes(subject.userId)) ||
      (subject.plan && targeting.plans?.includes(subject.plan));
    if (targeted) {
      const v = this.pickVariant(row, subject);
      return { enabled: true, variant: v, reason: 'targeted', flagKey: key };
    }

    const bucket = this.bucket(row.salt, key, subject);
    const inRollout = bucket < row.rolloutPct * 100;
    if (!inRollout) {
      return { enabled: false, variant: 'off', reason: 'rollout_excluded', flagKey: key };
    }
    const v = this.pickVariant(row, subject);

    // sampled exposure logging — async, fire-and-forget
    if (Math.random() < this.exposureSample) {
      this.logExposure(row.id, subject, v).catch((e) =>
        this.logger.warn(`exposure log failed: ${e.message}`),
      );
    }

    return { enabled: true, variant: v, reason: 'rollout', flagKey: key };
  }

  /** 批量评估，一次 round-trip，前端首屏拿一堆 flag 用 */
  async evaluateMany(keys: string[], subject: EvaluateSubject): Promise<Record<string, EvaluateResult>> {
    const out: Record<string, EvaluateResult> = {};
    await Promise.all(
      keys.map(async (k) => {
        out[k] = await this.evaluate(k, subject);
      }),
    );
    return out;
  }

  /** 纯计算 bucket — 暴露出来供测试 */
  bucket(salt: string, flagKey: string, subject: EvaluateSubject): number {
    const subjectKey = subject.userId ?? subject.tenantId ?? 'anonymous';
    return fnv1a(`${salt}:${flagKey}:${subjectKey}`) % 10000;
  }

  private pickVariant(row: any, subject: EvaluateSubject): string {
    const variants: string[] = row.variants ?? [];
    if (!variants.length) return 'on';
    const b = this.bucket(row.salt + ':variant', row.key, subject);
    const idx = Math.floor((b / 10000) * variants.length);
    return variants[Math.min(idx, variants.length - 1)];
  }

  private async load(key: string, tenantId?: string): Promise<any | null> {
    const cacheKey = `${tenantId ?? 'global'}:${key}`;
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.row;

    // tenant-scoped flag wins over global; one query for both
    const rows = await this.prisma.featureFlag.findMany({
      where: { key, OR: [{ tenantId }, { tenantId: null }] },
      take: 2,
    });
    const tenantScoped = rows.find((r) => r.tenantId === tenantId);
    const globalScoped = rows.find((r) => r.tenantId === null);
    const row = tenantScoped ?? globalScoped ?? null;
    this.cache.set(cacheKey, { row, expiresAt: Date.now() + this.cacheTtlMs });
    return row;
  }

  private async logExposure(flagId: string, subject: EvaluateSubject, variant: string) {
    // 旧版每次 INSERT —— 高 QPS 直接打挂 DB。改成 buffer + batch flush。
    if (this.exposureBuffer.length >= BUFFER_MAX_SIZE * 2) {
      // 极端背压：DB 写不过来时直接丢，比阻塞业务好；用 dropped 计数器告警
      this.dropped++;
      // 节流过的告警：5 分钟一次。AlertService 自身还有 24h dedupe，这里只是更紧的本地限速。
      const now = Date.now();
      if (this.alerts && now - this.lastBackpressureAlertAt > this.BACKPRESSURE_ALERT_THROTTLE_MS) {
        this.lastBackpressureAlertAt = now;
        this.alerts.send({
          dedupeKey: 'flag.exposure.backpressure',
          severity: 'warning',
          title: 'Feature flag exposure buffer dropping events',
          body: `Buffer hit its hard cap (${BUFFER_MAX_SIZE * 2}) and started dropping exposures. DB writes can't keep up with eval rate. Consider lowering exposureSample, scaling DB, or sharding writes.`,
          fields: {
            droppedSinceBoot: String(this.dropped),
            bufferSize: String(this.exposureBuffer.length),
            hardCap: String(BUFFER_MAX_SIZE * 2),
          },
        });
      }
      return;
    }
    this.exposureBuffer.push({
      flagId,
      tenantId: subject.tenantId ?? null,
      userId: subject.userId ?? null,
      variant,
      context: subject.context ?? {},
      createdAt: new Date(),
    });
    if (this.exposureBuffer.length >= BUFFER_MAX_SIZE) {
      // 立即 flush — setImmediate 让当前 evaluate 先返回
      setImmediate(() => this.flushBuffer().catch(() => {}));
    } else {
      this.scheduleFlush();
    }
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushBuffer().catch((e) => this.logger.warn(`flushBuffer failed: ${e.message}`));
    }, BUFFER_FLUSH_MS);
  }

  private async flushBuffer() {
    if (this.flushing) return; // 已经在刷，跳过
    if (!this.exposureBuffer.length) return;
    this.flushing = true;
    try {
      // 一次拷出 buffer，避免边写边追
      const drained = this.exposureBuffer;
      this.exposureBuffer = [];
      // 切分批次（PG 不喜欢一条 SQL 几千 VALUES，分 200 一批稳）
      for (let i = 0; i < drained.length; i += BUFFER_MAX_BATCH) {
        const batch = drained.slice(i, i + BUFFER_MAX_BATCH);
        try {
          await this.prisma.featureFlagExposure.createMany({
            data: batch.map((b) => ({
              flagId: b.flagId,
              tenantId: b.tenantId,
              userId: b.userId,
              variant: b.variant,
              context: b.context as any,
              createdAt: b.createdAt,
            })),
            skipDuplicates: true,
          });
        } catch (e: any) {
          this.logger.warn(`exposure batch flush failed (${batch.length} rows): ${e.message}`);
          // 失败的批次不放回 buffer —— 是 INSERT 失败的话再 retry 几乎一定还会失败
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  /** ops 看曝光 buffer 状态 */
  exposureStats() {
    return {
      buffered: this.exposureBuffer.length,
      droppedSinceBoot: this.dropped,
      flushTimerActive: !!this.flushTimer,
      flushing: this.flushing,
      maxSize: BUFFER_MAX_SIZE,
      flushIntervalMs: BUFFER_FLUSH_MS,
    };
  }

  invalidate(key?: string) {
    if (!key) {
      this.cache.clear();
      return;
    }
    for (const k of this.cache.keys()) if (k.endsWith(`:${key}`)) this.cache.delete(k);
  }

  // ---- Admin API ----

  async upsert(input: {
    key: string;
    tenantId?: string | null;
    description?: string;
    status?: 'off' | 'rollout' | 'on';
    rolloutPct?: number;
    targeting?: any;
    variants?: string[];
    salt?: string;
    metrics?: string[];
    updatedBy?: string;
  }) {
    const row = await this.prisma.featureFlag.upsert({
      where: { tenantId_key: { tenantId: input.tenantId ?? null, key: input.key } } as any,
      create: {
        key: input.key,
        tenantId: input.tenantId ?? null,
        description: input.description,
        status: input.status ?? 'off',
        rolloutPct: clamp(input.rolloutPct ?? 0, 0, 100),
        targeting: input.targeting ?? {},
        variants: input.variants ?? [],
        salt: input.salt ?? randomSalt(),
        metrics: input.metrics ?? [],
        updatedBy: input.updatedBy,
      },
      update: {
        description: input.description,
        status: input.status,
        rolloutPct: input.rolloutPct == null ? undefined : clamp(input.rolloutPct, 0, 100),
        targeting: input.targeting,
        variants: input.variants,
        salt: input.salt,
        metrics: input.metrics,
        updatedBy: input.updatedBy,
      },
    });
    this.invalidate(input.key);
    return row;
  }

  async list(tenantId?: string | null) {
    return this.prisma.featureFlag.findMany({
      where: tenantId === undefined ? {} : { OR: [{ tenantId }, { tenantId: null }] },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async delete(id: string) {
    const row = await this.prisma.featureFlag.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('flag not found');
    await this.prisma.featureFlag.delete({ where: { id } });
    this.invalidate(row.key);
    return { deleted: true };
  }

  /** A/B experiment 分析 — 每个 variant 的曝光数 + （可选）transition 到 attribution event 的转化数 */
  async experimentStats(flagId: string, sinceDays = 7) {
    const since = new Date(Date.now() - sinceDays * 86400_000);
    const exposures = await this.prisma.featureFlagExposure.groupBy({
      by: ['variant'],
      where: { flagId, createdAt: { gte: since } },
      _count: { _all: true },
    });
    const total = exposures.reduce((s, e) => s + e._count._all, 0);
    return {
      flagId,
      sinceDays,
      totalExposures: total,
      // 注意 exposureSample = 0.1 — 实际曝光是这里 * 10
      variants: exposures.map((e) => ({
        variant: e.variant,
        sampledExposures: e._count._all,
        estimatedExposures: e._count._all * 10,
        share: total ? +(e._count._all / total).toFixed(3) : 0,
      })),
    };
  }

  /**
   * Conversion / lift 分析：把 FeatureFlagExposure 和 AttributionEvent 在 userId 上 join。
   *
   * 算法:
   *   1. 对每个 (variant, userId) 取第一次 exposure（user 第一次被分桶的时间）
   *   2. 该 user 在 first-exposure 之后是否发生过 attribution event = <eventKey>（仅算第一次）
   *   3. variant 内：n=独立用户数, x=转化用户数, p=x/n
   *   4. 选 "control"（默认 variants[0] 或显式传入）做基线，算 lift = (p - p0) / p0
   *   5. 2-proportion z-test 近似 p-value
   *
   * 注意:
   *   - 必须 userId 不空（曝光时 subject.userId 给到才行 —— anonymous 曝光算不进 lift）
   *   - 同一个 user 同一变体多次曝光只算一次
   *   - 用 SQL 一次出结果（避免拉全量到内存）
   */
  async experimentConversion(input: {
    flagId: string;
    eventKey: string;
    sinceDays?: number;
    controlVariant?: string;
  }): Promise<{
    flagId: string;
    eventKey: string;
    sinceDays: number;
    control: string | null;
    variants: Array<{
      variant: string;
      users: number;
      conversions: number;
      rate: number;
      lift: number | null;
      z: number | null;
      significant: boolean;
    }>;
  }> {
    const sinceDays = input.sinceDays ?? 14;
    const since = new Date(Date.now() - sinceDays * 86400_000);

    // 一条 SQL: 每个 (variant, userId) 第一次曝光时间 + 是否在之后转化
    const rows = await this.prisma.$queryRaw<
      Array<{ variant: string; users: bigint; conversions: bigint }>
    >`
      WITH first_exposure AS (
        SELECT variant, user_id, MIN(created_at) AS first_at
        FROM feature_flag_exposures
        WHERE flag_id = ${input.flagId}::uuid
          AND user_id IS NOT NULL
          AND created_at >= ${since}
        GROUP BY variant, user_id
      ),
      conversions AS (
        SELECT fe.variant, fe.user_id
        FROM first_exposure fe
        WHERE EXISTS (
          SELECT 1 FROM attribution_events ae
          WHERE ae.user_id = fe.user_id
            AND ae.event = ${input.eventKey}
            AND ae.created_at >= fe.first_at
        )
      )
      SELECT
        fe.variant,
        COUNT(DISTINCT fe.user_id)::bigint AS users,
        COUNT(DISTINCT c.user_id)::bigint AS conversions
      FROM first_exposure fe
      LEFT JOIN conversions c ON c.variant = fe.variant AND c.user_id = fe.user_id
      GROUP BY fe.variant
      ORDER BY fe.variant
    `;

    // 选 control —— 默认第一个 variant，或者 input.controlVariant
    const flag = await this.prisma.featureFlag.findUnique({ where: { id: input.flagId } });
    const controlName =
      input.controlVariant ??
      (flag?.variants?.includes('control') ? 'control' : rows[0]?.variant ?? null);
    const control = rows.find((r) => r.variant === controlName);
    const p0 = control && Number(control.users) > 0 ? Number(control.conversions) / Number(control.users) : 0;
    const n0 = control ? Number(control.users) : 0;

    const variants = rows.map((r) => {
      const n = Number(r.users);
      const x = Number(r.conversions);
      const p = n > 0 ? x / n : 0;
      const lift = control && p0 > 0 && r.variant !== controlName ? (p - p0) / p0 : null;
      // 2-proportion z-test (pooled)
      let z: number | null = null;
      let significant = false;
      if (control && r.variant !== controlName && n > 0 && n0 > 0) {
        const pPool = (x + Number(control.conversions)) / (n + n0);
        const se = Math.sqrt(pPool * (1 - pPool) * (1 / n + 1 / n0));
        z = se > 0 ? (p - p0) / se : null;
        significant = z != null && Math.abs(z) > 1.96; // p < 0.05
      }
      return {
        variant: r.variant,
        users: n,
        conversions: x,
        rate: +p.toFixed(4),
        lift: lift == null ? null : +lift.toFixed(4),
        z: z == null ? null : +z.toFixed(3),
        significant,
      };
    });

    return {
      flagId: input.flagId,
      eventKey: input.eventKey,
      sinceDays,
      control: controlName,
      variants,
    };
  }

  /**
   * Cron 入口：跑所有"活跃实验"的所有 metric，把结果写进 experiment_results。
   * 活跃 = status != 'off' AND variants.length >= 2 AND metrics not empty
   *
   * 每次跑覆盖 14 天 + 30 天两个窗口（前端可以选择看哪个）。
   * (flagId, eventKey, computedFor) 唯一 —— 同一天重跑会 upsert 覆盖，不会堆积。
   */
  async computeAllExperimentResults(opts: { windowDays?: number; computedFor?: Date } = {}) {
    const windowDays = opts.windowDays ?? 14;
    const computedFor = opts.computedFor ?? startOfUtcDay(new Date());
    const flags = await this.prisma.featureFlag.findMany({
      where: { NOT: { status: 'off' } },
    });
    const active = flags.filter((f) => f.variants.length >= 2 && f.metrics.length > 0);
    this.logger.log(`computeAllExperimentResults: ${active.length} active experiments, window=${windowDays}d`);

    let computed = 0;
    let skipped = 0;
    for (const f of active) {
      for (const metric of f.metrics) {
        try {
          const result = await this.experimentConversion({
            flagId: f.id,
            eventKey: metric,
            sinceDays: windowDays,
          });
          const totalUsers = result.variants.reduce((s, v) => s + v.users, 0);
          if (totalUsers === 0) {
            skipped++;
            continue;
          }
          await this.prisma.experimentResult.upsert({
            where: {
              flagId_eventKey_computedFor: {
                flagId: f.id,
                eventKey: metric,
                computedFor,
              },
            } as any,
            create: {
              flagId: f.id,
              eventKey: metric,
              computedFor,
              windowDays,
              control: result.control,
              payload: result as any,
              totalUsers,
            },
            update: {
              windowDays,
              control: result.control,
              payload: result as any,
              totalUsers,
              computedAt: new Date(),
            },
          });
          computed++;
        } catch (e: any) {
          this.logger.warn(`computeAllExperimentResults: flag=${f.key} metric=${metric} failed: ${e.message}`);
        }
      }
    }
    return { activeExperiments: active.length, computed, skipped };
  }

  /**
   * 读取 cached 结果：找该 flag 最近一次的 computed snapshot。
   * 不存在 cache 时回退到实时计算（保证 UI 不会因为 cron 还没跑而白屏）。
   */
  async getCachedConversion(flagId: string, eventKey: string): Promise<{
    cached: boolean;
    computedFor: Date | null;
    result: any;
  }> {
    const row = await this.prisma.experimentResult.findFirst({
      where: { flagId, eventKey },
      orderBy: { computedFor: 'desc' },
    });
    if (row) {
      return { cached: true, computedFor: row.computedFor, result: row.payload };
    }
    // fallback: 实时算（首屏没缓存时也能用）
    const live = await this.experimentConversion({ flagId, eventKey, sinceDays: 14 });
    return { cached: false, computedFor: null, result: live };
  }

  /**
   * 历史趋势：返回最近 N 天的每日 snapshot。前端把它画成多变体折线图。
   *
   * 返回结构为面向 UI 友好的 wide format —— 每一行是一天，列是变体的 rate。
   * 同时附 raw（每天的原始 payload 数组）方便看 lift/z-score 详情。
   */
  async getConversionHistory(input: {
    flagId: string;
    eventKey: string;
    days?: number;
  }): Promise<{
    flagId: string;
    eventKey: string;
    days: number;
    variants: string[];
    // 每天一行: { date: '2026-05-10', rates: { control: 0.12, blue: 0.15 }, users: { control: 200, blue: 198 } }
    series: Array<{
      date: string;
      rates: Record<string, number>;
      users: Record<string, number>;
      conversions: Record<string, number>;
      totalUsers: number;
      windowDays: number;
    }>;
  }> {
    const days = Math.min(input.days ?? 30, 180);
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - days);
    since.setUTCHours(0, 0, 0, 0);

    const rows = await this.prisma.experimentResult.findMany({
      where: { flagId: input.flagId, eventKey: input.eventKey, computedFor: { gte: since } },
      orderBy: { computedFor: 'asc' },
    });

    const allVariants = new Set<string>();
    const series = rows.map((r) => {
      const payload = r.payload as any;
      const rates: Record<string, number> = {};
      const users: Record<string, number> = {};
      const conversions: Record<string, number> = {};
      for (const v of payload.variants ?? []) {
        allVariants.add(v.variant);
        rates[v.variant] = v.rate;
        users[v.variant] = v.users;
        conversions[v.variant] = v.conversions;
      }
      return {
        date: r.computedFor.toISOString().slice(0, 10),
        rates,
        users,
        conversions,
        totalUsers: r.totalUsers,
        windowDays: r.windowDays,
      };
    });

    return {
      flagId: input.flagId,
      eventKey: input.eventKey,
      days,
      variants: Array.from(allVariants).sort(),
      series,
    };
  }
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

// ---- helpers ----

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function randomSalt(): string {
  return createHash('sha1').update(`${Date.now()}-${Math.random()}`).digest('hex').slice(0, 8);
}
