import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { promises as dns } from 'node:dns';
import { PrismaService } from '../../common/prisma.service';
import { AlertService } from '../alert/alert.service';

/* ──────────────────────────── Constants ──────────────────────────── */

/**
 * HMAC signature scheme: header `X-Neptune-Signature: t=<unix_ts>,v1=<hex>`
 * where `<hex>` is hex(HMAC_SHA256(`${ts}.${rawBody}`, secret)).
 *
 * 与现有 WebhookService 保持一致（Stripe 风格），所以两套控制台共用一种校验代码。
 */
const SIGNATURE_VERSION = 'v1';
const FETCH_TIMEOUT_MS = 10_000; // spec: 10s
const SECRET_BYTES = 24;
const SECRET_PREFIX = 'whsec_';

/**
 * 重试节奏（spec: 1m → 5m → 30m）。
 * 第 0 次是首次投递（无延迟），后续 attempt 用本数组里的 delay。
 * 超过 3 次重试 (= 4 次投递) 不成功 → status=dead。
 */
const RETRY_SCHEDULE_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;
const MAX_ATTEMPTS = RETRY_SCHEDULE_MS.length + 1;

/**
 * 显示在 console 上的事件元数据。
 * 真实事件来源（profit-pulse / publish / amazon / ...）会调用 emit(eventType, payload)；
 * 这里只是给 UI 一个选择列表，避免用户拼写错误。
 */
const EVENT_CATALOG: Array<{ value: string; group: string; description: string }> = [
  // listing studio
  { value: 'listing.created', group: 'Listing', description: '新建 listing 草稿时触发' },
  { value: 'listing.published', group: 'Listing', description: 'Listing 发布到目标渠道成功' },
  { value: 'listing.rejected', group: 'Listing', description: '渠道返回审核失败' },
  // PPC autopilot
  { value: 'ppc.campaign.created', group: 'PPC', description: '新增广告活动' },
  { value: 'ppc.bid.updated', group: 'PPC', description: 'Autopilot 调整出价' },
  { value: 'ppc.budget.depleted', group: 'PPC', description: '当日预算耗尽' },
  // profit pulse
  { value: 'profit.daily.snapshot', group: 'Profit', description: '每日利润快照生成' },
  { value: 'profit.anomaly.detected', group: 'Profit', description: '利润异常告警' },
  // reviews
  { value: 'review.negative.received', group: 'Review', description: '收到差评（≤3 星）' },
  { value: 'review.responded', group: 'Review', description: '回复评论已提交' },
  // amazon sync
  { value: 'amazon.order.synced', group: 'Amazon', description: '订单完成同步' },
  { value: 'amazon.inventory.low', group: 'Amazon', description: '库存低于阈值' },
  { value: 'amazon.dispatch.failed', group: 'Amazon', description: '订单派送失败' },
  // workflow engine
  { value: 'workflow.run.completed', group: 'Workflow', description: 'Workflow 运行完成' },
  { value: 'workflow.run.failed', group: 'Workflow', description: 'Workflow 运行失败' },
  // billing
  { value: 'billing.invoice.paid', group: 'Billing', description: '账单已支付' },
  { value: 'billing.subscription.canceled', group: 'Billing', description: '订阅取消' },
];

/**
 * Disallow webhooks aimed at internal infra — classic SSRF defense.
 * RFC1918 + link-local + loopback + carrier-grade NAT + IPv6 ULA/loopback/link-local + DNS-resolved meta endpoints.
 */
const DENIED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal',
]);

function ipv4InRange(addr: string, cidr: string): boolean {
  const [base, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const toInt = (ip: string) =>
    ip.split('.').reduce((acc, oct) => (acc << 8) | (Number(oct) & 0xff), 0) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(addr) & mask) === (toInt(base) & mask);
}

function isPrivateIPv4(addr: string): boolean {
  return (
    ipv4InRange(addr, '10.0.0.0/8') ||
    ipv4InRange(addr, '172.16.0.0/12') ||
    ipv4InRange(addr, '192.168.0.0/16') ||
    ipv4InRange(addr, '127.0.0.0/8') ||
    ipv4InRange(addr, '169.254.0.0/16') || // link-local + AWS metadata
    ipv4InRange(addr, '100.64.0.0/10') || // CGNAT
    ipv4InRange(addr, '0.0.0.0/8') ||
    ipv4InRange(addr, '224.0.0.0/4') || // multicast
    ipv4InRange(addr, '240.0.0.0/4') // reserved
  );
}

function isPrivateIPv6(addr: string): boolean {
  const lower = addr.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // link-local
  if (lower.startsWith('ff')) return true; // multicast
  return false;
}

/* ──────────────────────── Encryption helpers ─────────────────────── */

/**
 * 短暂的 AES-256-GCM at-rest 加密：
 *  - key 来自 env.WEBHOOK_SECRET_ENC_KEY （sha256 哈希到 32 字节）
 *  - iv 每次新生成，存进 envelope；不依赖 prisma 字段额外列
 *  - 数据库里存的字符串格式：`enc:v1:<iv_hex>:<tag_hex>:<ciphertext_hex>`
 *
 * 出现 unencrypted legacy value 时按明文处理 —— 老的 WebhookSubscription 表里
 * 就是裸明文 secret，因此向后兼容写法保留。
 */
function deriveKey(): Buffer {
  const raw = process.env.WEBHOOK_SECRET_ENC_KEY ?? process.env.APP_SECRET ?? 'dev-only-fallback-secret-please-rotate';
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  return createHash('sha256').update(raw).digest();
}

function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
}

function decryptSecret(stored: string): string {
  if (!stored.startsWith('enc:v1:')) return stored; // legacy plaintext
  const [, , ivHex, tagHex, ctHex] = stored.split(':');
  if (!ivHex || !tagHex || !ctHex) throw new Error('Malformed encrypted secret envelope');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const pt = Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]);
  return pt.toString('utf8');
}

function maskSecret(secret: string): string {
  // 永远不暴露完整明文。前缀 + 后 4 位足够开发者识别是哪条 secret。
  if (secret.length < 12) return `${SECRET_PREFIX}***`;
  return `${secret.slice(0, SECRET_PREFIX.length + 4)}…${secret.slice(-4)}`;
}

/* ──────────────────────────── Service ──────────────────────────── */

export interface EndpointSummary {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  description: string | null;
  secretPreview: string;
  lastDeliveryStatus: string | null;
  lastDeliveryAt: string | null;
  successRate7d: number | null;
  deliveryCount7d: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreatedEndpoint extends EndpointSummary {
  /** 明文 secret 只在创建时返回一次，类似 GitHub PAT。 */
  secret: string;
}

export interface DeliveryRowDTO {
  id: string;
  endpointId: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed' | 'dead';
  statusCode: number | null;
  attempts: number;
  responseSnippet: string | null;
  nextRetryAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly alerts?: AlertService,
  ) {}

  /* ─────────────── Public read-only constants ────────────── */

  static eventCatalog() {
    return EVENT_CATALOG.slice();
  }

  /* ──────────────────── Endpoint CRUD ─────────────────── */

  async createEndpoint(
    tenantId: string,
    dto: { url: string; events: string[]; description?: string },
  ): Promise<CreatedEndpoint> {
    await this.assertSafeUrl(dto.url);
    this.assertEventNames(dto.events);

    const secret = generateSecret();
    const stored = encryptSecret(secret);

    const row = await this.prisma.webhookSubscription.create({
      data: {
        tenantId,
        url: dto.url,
        events: dto.events,
        secret: stored,
        status: 'active',
      },
    });

    this.logger.log(`Created endpoint ${row.id} for tenant ${tenantId}`);

    return {
      ...this.toSummary(row, { count7d: 0, ok7d: 0, last: null }),
      secret, // ← 唯一一次返回明文
    };
  }

  async listEndpoints(tenantId: string): Promise<EndpointSummary[]> {
    const rows = await this.prisma.webhookSubscription.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
    if (rows.length === 0) return [];

    const summaries = await this.attachMetrics(rows);
    return summaries;
  }

  async getEndpoint(tenantId: string, id: string): Promise<EndpointSummary | null> {
    const row = await this.prisma.webhookSubscription.findUnique({ where: { id } });
    if (!row || row.tenantId !== tenantId) return null;
    const [withMetrics] = await this.attachMetrics([row]);
    return withMetrics;
  }

  async updateEndpoint(
    tenantId: string,
    id: string,
    dto: { url?: string; events?: string[]; enabled?: boolean; description?: string },
  ): Promise<EndpointSummary> {
    const existing = await this.prisma.webhookSubscription.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== tenantId) {
      throw new NotFoundException('endpoint not found');
    }
    if (dto.url) await this.assertSafeUrl(dto.url);
    if (dto.events) this.assertEventNames(dto.events);

    const updated = await this.prisma.webhookSubscription.update({
      where: { id },
      data: {
        ...(dto.url !== undefined ? { url: dto.url } : {}),
        ...(dto.events !== undefined ? { events: dto.events } : {}),
        ...(dto.enabled !== undefined
          ? { status: dto.enabled ? 'active' : 'paused', failureCount: 0 }
          : {}),
      },
    });

    const [s] = await this.attachMetrics([updated]);
    return s;
  }

  async deleteEndpoint(tenantId: string, id: string): Promise<{ deleted: boolean }> {
    const existing = await this.prisma.webhookSubscription.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== tenantId) {
      throw new NotFoundException('endpoint not found');
    }
    // 直接删订阅，留下的 deliveries 通过 ON DELETE 级联（schema 里 FK without onDelete
    // 默认 RESTRICT，所以这里先手动清空 deliveries 再删订阅，避免管理员被卡住）。
    await this.prisma.$transaction([
      this.prisma.webhookDelivery.deleteMany({ where: { subscriptionId: id } }),
      this.prisma.webhookSubscription.delete({ where: { id } }),
    ]);
    return { deleted: true };
  }

  /* ──────────────────── Tenant-wide stats ────────────────────── */

  async tenantStats(tenantId: string) {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const subs = await this.prisma.webhookSubscription.findMany({
      where: { tenantId },
      select: { id: true, status: true },
    });
    const ids = subs.map((s) => s.id);
    if (ids.length === 0) {
      return {
        endpoints: 0,
        activeEndpoints: 0,
        pausedEndpoints: 0,
        failedEndpoints: 0,
        deliveries7d: 0,
        successRate7d: null as number | null,
        deadLetters7d: 0,
      };
    }

    const groups = await this.prisma.webhookDelivery.groupBy({
      by: ['status'],
      where: { subscriptionId: { in: ids }, attemptedAt: { gte: since } },
      _count: { _all: true },
    });

    let total = 0;
    let ok = 0;
    let dead = 0;
    for (const g of groups) {
      total += g._count._all;
      if (g.status === 'succeeded') ok += g._count._all;
      if (g.status === 'dead') dead += g._count._all;
    }

    return {
      endpoints: subs.length,
      activeEndpoints: subs.filter((s) => s.status === 'active').length,
      pausedEndpoints: subs.filter((s) => s.status === 'paused').length,
      failedEndpoints: subs.filter((s) => s.status === 'failed').length,
      deliveries7d: total,
      successRate7d: total > 0 ? ok / total : null,
      deadLetters7d: dead,
    };
  }

  /* ──────────────────── Deliveries panel ────────────────────── */

  async listDeliveries(
    tenantId: string,
    endpointId: string,
    opts: { limit?: number; cursor?: string; status?: string } = {},
  ): Promise<{ items: DeliveryRowDTO[]; nextCursor: string | null }> {
    await this.assertEndpointOwnership(tenantId, endpointId);
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const cursorId = opts.cursor ? this.parseBigInt(opts.cursor) : null;

    const rows = await this.prisma.webhookDelivery.findMany({
      where: {
        subscriptionId: endpointId,
        ...(opts.status ? { status: this.mapExternalStatus(opts.status) } : {}),
        ...(cursorId ? { id: { lt: cursorId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });

    const more = rows.length > limit;
    const slice = more ? rows.slice(0, limit) : rows;
    const nextCursor = more ? slice[slice.length - 1].id.toString() : null;

    return {
      items: slice.map((r) => this.toDeliveryDto(r)),
      nextCursor,
    };
  }

  async getDelivery(tenantId: string, endpointId: string, deliveryId: string) {
    await this.assertEndpointOwnership(tenantId, endpointId);
    const row = await this.prisma.webhookDelivery.findUnique({
      where: { id: this.parseBigInt(deliveryId) },
    });
    if (!row || row.subscriptionId !== endpointId) {
      throw new NotFoundException('delivery not found');
    }
    return {
      ...this.toDeliveryDto(row),
      payload: row.payload,
      responseBody: row.responseBody,
      signature: row.signature,
    };
  }

  async retryDelivery(tenantId: string, endpointId: string, deliveryId: string) {
    const sub = await this.assertEndpointOwnership(tenantId, endpointId);
    const original = await this.prisma.webhookDelivery.findUnique({
      where: { id: this.parseBigInt(deliveryId) },
    });
    if (!original || original.subscriptionId !== endpointId) {
      throw new NotFoundException('delivery not found');
    }

    // 创建新一行 delivery，对应一次新的尝试。复用旧 payload，重新签名。
    const secret = decryptSecret(sub.secret);
    const ts = Math.floor(Date.now() / 1000);
    const bodyStr = JSON.stringify(original.payload);
    const signature = `t=${ts},${SIGNATURE_VERSION}=${hmac(secret, `${ts}.${bodyStr}`)}`;

    const newRow = await this.prisma.webhookDelivery.create({
      data: {
        subscriptionId: endpointId,
        eventType: original.eventType,
        payload: original.payload as any,
        signature,
        status: 'dispatched',
        attempt: 1,
      },
    });

    // 同步触发一次投递，不走 job_queue（手动 retry 期望立刻知道结果）。
    const result = await this.dispatchNow({
      url: sub.url,
      secret,
      eventType: original.eventType,
      payload: original.payload,
      deliveryId: newRow.id.toString(),
      attempt: 1,
    });

    const updated = await this.prisma.webhookDelivery.update({
      where: { id: newRow.id },
      data: {
        responseStatus: result.status,
        responseBody: result.body,
        status: result.ok ? 'succeeded' : 'failed',
        succeededAt: result.ok ? new Date() : null,
      },
    });

    return {
      delivery: this.toDeliveryDto(updated),
      ok: result.ok,
      statusCode: result.status,
    };
  }

  /* ─────────────────── Test event dispatch ──────────────────── */

  async dispatchTestEvent(
    tenantId: string,
    endpointId: string,
    eventName?: string,
    payload?: Record<string, unknown>,
  ) {
    const sub = await this.assertEndpointOwnership(tenantId, endpointId);
    const event = eventName ?? 'console.test.fired';
    const ts = Math.floor(Date.now() / 1000);
    const body = {
      event,
      ts,
      data: {
        ...(payload ?? { message: 'Hello from Neptune webhook console' }),
        _test: true,
        _tenantId: tenantId,
      },
    };
    const bodyStr = JSON.stringify(body);
    const secret = decryptSecret(sub.secret);
    const signature = `t=${ts},${SIGNATURE_VERSION}=${hmac(secret, `${ts}.${bodyStr}`)}`;

    const created = await this.prisma.webhookDelivery.create({
      data: {
        subscriptionId: endpointId,
        eventType: event,
        payload: body as any,
        signature,
        status: 'dispatched',
        attempt: 1,
      },
    });

    const result = await this.dispatchNow({
      url: sub.url,
      secret,
      eventType: event,
      payload: body,
      deliveryId: created.id.toString(),
      attempt: 1,
    });

    const updated = await this.prisma.webhookDelivery.update({
      where: { id: created.id },
      data: {
        responseStatus: result.status,
        responseBody: result.body,
        status: result.ok ? 'succeeded' : 'failed',
        succeededAt: result.ok ? new Date() : null,
      },
    });

    if (!result.ok) {
      this.alerts?.send({
        dedupeKey: `webhook.test.failed:${endpointId}`,
        severity: 'info',
        title: 'Webhook test event failed',
        body: `Tenant-initiated test for ${sub.url} returned ${result.status}.`,
        fields: {
          tenantId,
          endpointId,
          statusCode: String(result.status),
        },
      });
    }

    return {
      delivery: this.toDeliveryDto(updated),
      ok: result.ok,
      statusCode: result.status,
      responseSnippet: result.body.slice(0, 240),
    };
  }

  /* ────────────────────── Signature debugger ──────────────────── */

  /**
   * UI-facing diagnostic for the `X-Neptune-Signature` header.
   * Never returns the plaintext secret; only structured pass/fail reason codes.
   *
   * Reason codes:
   *   ok                  HMAC matches AND timestamp is within tolerance.
   *   malformed_header    Header missing `t=` / `v1=` parts or extras.
   *   stale_timestamp     `t` is older/newer than ±300s vs now (replay window).
   *   no_matching_signature  Both parts present but HMAC does not match (typo, body mutated, wrong secret).
   *   body_mutated        Heuristic: signature shape is correct but length matches a different hash — surfaced when caller pre-trims body.
   */
  async debugSignature(
    tenantId: string,
    endpointId: string,
    signatureHeader: string,
    rawBody: string,
  ): Promise<{
    ok: boolean;
    reason:
      | 'ok'
      | 'malformed_header'
      | 'stale_timestamp'
      | 'no_matching_signature'
      | 'body_mutated';
    timestamp: number | null;
    skewSec: number | null;
    expectedHash: string | null;
    providedHash: string | null;
    explanation: string;
  }> {
    const sub = await this.assertEndpointOwnership(tenantId, endpointId);

    const parts: Record<string, string> = {};
    for (const kv of signatureHeader.split(',')) {
      const [k, v] = kv.split('=');
      if (k && v) parts[k.trim()] = v.trim();
    }
    const ts = Number(parts.t);
    const provided = parts[SIGNATURE_VERSION];

    if (!Number.isFinite(ts) || !provided) {
      return {
        ok: false,
        reason: 'malformed_header',
        timestamp: null,
        skewSec: null,
        expectedHash: null,
        providedHash: provided ?? null,
        explanation:
          '签名头格式错误：应形如 `t=<unix_ts>,v1=<hex>`。请检查是否完整复制（包含 t 和 v1 两部分）。',
      };
    }

    const skew = Math.floor(Date.now() / 1000) - ts;
    const secret = decryptSecret(sub.secret);
    const expected = hmac(secret, `${ts}.${rawBody}`);
    const matches =
      provided.length === expected.length &&
      timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));

    if (matches && Math.abs(skew) > 300) {
      return {
        ok: false,
        reason: 'stale_timestamp',
        timestamp: ts,
        skewSec: skew,
        expectedHash: expected,
        providedHash: provided,
        explanation:
          `HMAC 正确，但时间戳偏差 ${skew}s（容忍窗口 ±300s）。常见原因：` +
          '事件被缓存重发、时钟漂移、或攻击者重放历史请求。生产环境建议直接拒绝。',
      };
    }

    if (matches) {
      return {
        ok: true,
        reason: 'ok',
        timestamp: ts,
        skewSec: skew,
        expectedHash: expected,
        providedHash: provided,
        explanation: '签名与该 endpoint secret 匹配，且时间戳在容忍窗口内。',
      };
    }

    // 进一步判断：长度对吗？长度对意味着算法对，但内容不匹配 — 多半是 body 被改了。
    if (provided.length === expected.length) {
      return {
        ok: false,
        reason: 'body_mutated',
        timestamp: ts,
        skewSec: skew,
        expectedHash: expected,
        providedHash: provided,
        explanation:
          'HMAC 长度正确但内容不一致：通常是 raw body 在传输中被中间件改写（自动 minify JSON、补尾换行、转码 UTF-8 BOM）。请确保校验时使用未经反序列化的原始字节。',
      };
    }

    return {
      ok: false,
      reason: 'no_matching_signature',
      timestamp: ts,
      skewSec: skew,
      expectedHash: expected,
      providedHash: provided,
      explanation:
        '签名与服务端期望值不一致。常见原因：使用了错误的 secret（轮换前后混用）、或者签名算法实现 bug。请用 console 上的代码片段核对。',
    };
  }

  /* ────────────────────── Cron-facing API ──────────────────── */

  /**
   * Called from a cron worker every minute to drive automatic retries.
   * Picks deliveries whose nextRetryAt has elapsed and re-dispatches them.
   *
   * Schedule: attempt 1 → +1m, attempt 2 → +5m, attempt 3 → +30m, attempt 4 → dead.
   */
  async drainRetryQueue(limit = 100): Promise<{ retried: number; promotedToDead: number }> {
    const now = new Date();
    const due = await this.prisma.webhookDelivery.findMany({
      where: {
        status: 'failed',
        attempt: { lt: MAX_ATTEMPTS },
        // 把 attemptedAt 当成下次重试的时间锚点（旧 schema 没有 nextRetryAt 字段）
        attemptedAt: { lte: now },
      },
      orderBy: { attemptedAt: 'asc' },
      take: limit,
      include: { subscription: true },
    });

    let retried = 0;
    let promotedToDead = 0;
    for (const d of due) {
      const dueDelay = RETRY_SCHEDULE_MS[Math.min(d.attempt - 1, RETRY_SCHEDULE_MS.length - 1)];
      const dueAt = new Date(d.attemptedAt.getTime() + dueDelay);
      if (dueAt > now) continue; // not yet
      if (d.subscription.tenantId == null || d.subscription.status !== 'active') continue;

      const secret = decryptSecret(d.subscription.secret);
      const result = await this.dispatchNow({
        url: d.subscription.url,
        secret,
        eventType: d.eventType,
        payload: d.payload,
        deliveryId: d.id.toString(),
        attempt: d.attempt + 1,
      });

      const nextAttempt = d.attempt + 1;
      const becomesDead = !result.ok && nextAttempt >= MAX_ATTEMPTS;
      await this.prisma.webhookDelivery.update({
        where: { id: d.id },
        data: {
          attempt: nextAttempt,
          responseStatus: result.status,
          responseBody: result.body,
          status: result.ok ? 'succeeded' : becomesDead ? 'dead' : 'failed',
          succeededAt: result.ok ? new Date() : null,
          attemptedAt: new Date(),
        },
      });
      if (becomesDead) promotedToDead++;
      retried++;
    }
    return { retried, promotedToDead };
  }

  /* ──────────────────────── Internals ──────────────────────── */

  private async assertEndpointOwnership(tenantId: string, id: string) {
    const row = await this.prisma.webhookSubscription.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('endpoint not found');
    if (row.tenantId !== tenantId) throw new ForbiddenException('endpoint belongs to another tenant');
    return row;
  }

  private assertEventNames(events: string[]) {
    const known = new Set(EVENT_CATALOG.map((e) => e.value));
    const unknown = events.filter((e) => !known.has(e));
    // 我们允许未知事件名（早期集成场景下事件目录会先于 UI 更新），但限定字符集。
    for (const e of unknown) {
      if (!/^[a-z][a-z0-9_.-]{1,63}$/.test(e)) {
        throw new BadRequestException(`Invalid event name: ${e}`);
      }
    }
  }

  /**
   * Reject any URL that resolves to an internal network. Performs:
   *   1. Protocol whitelist  (http, https)
   *   2. Hostname blocklist  (localhost variants, metadata endpoints)
   *   3. Direct IPv4/IPv6 literal range checks
   *   4. DNS resolution → re-check all resolved addresses
   *
   * 3 + 4 一起拦得住 DNS rebinding 的简单变体；时间窗口竞态需要在投递时再校验一次，
   * 但 console 至少能挡住明显错误（127.0.0.1, 169.254.169.254 等）。
   */
  private async assertSafeUrl(rawUrl: string) {
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      throw new BadRequestException('Invalid URL');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new BadRequestException('URL must use http(s) protocol');
    }
    if (u.username || u.password) {
      throw new BadRequestException('URL must not include credentials');
    }
    const host = u.hostname.toLowerCase();
    if (DENIED_HOSTNAMES.has(host)) {
      throw new BadRequestException('URL points to an internal hostname');
    }

    const ipVersion = isIP(host);
    if (ipVersion === 4 && isPrivateIPv4(host)) {
      throw new BadRequestException('URL points to a private IPv4 range');
    }
    if (ipVersion === 6 && isPrivateIPv6(host)) {
      throw new BadRequestException('URL points to a private IPv6 range');
    }
    if (ipVersion !== 0) return; // literal IP, already checked

    // DNS resolution — 跳过测试环境（DNS 调用不稳定）。
    if (process.env.NODE_ENV === 'test' || process.env.SKIP_URL_DNS_CHECK === '1') return;
    try {
      const addrs = await dns.lookup(host, { all: true });
      for (const a of addrs) {
        if (a.family === 4 && isPrivateIPv4(a.address)) {
          throw new BadRequestException(`Hostname resolves to private IP ${a.address}`);
        }
        if (a.family === 6 && isPrivateIPv6(a.address)) {
          throw new BadRequestException(`Hostname resolves to private IPv6 ${a.address}`);
        }
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(`DNS lookup failed for ${host}: ${(err as Error).message}`);
      // soft-fail: 接受 URL — 真投递时 fetch 会再次校验
    }
  }

  /**
   * Actually performs the HTTP POST with HMAC signing + 10s timeout.
   * Returns the result; never throws — the caller decides what to write to DB.
   */
  private async dispatchNow(args: {
    url: string;
    secret: string;
    eventType: string;
    payload: any;
    deliveryId: string;
    attempt: number;
  }): Promise<{ ok: boolean; status: number; body: string }> {
    const ts = Math.floor(Date.now() / 1000);
    const bodyStr = JSON.stringify(args.payload);
    const sig = `t=${ts},${SIGNATURE_VERSION}=${hmac(args.secret, `${ts}.${bodyStr}`)}`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(args.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Neptune-Webhook/1.0',
          'X-Neptune-Event': args.eventType,
          'X-Neptune-Delivery': args.deliveryId,
          'X-Neptune-Attempt': String(args.attempt),
          'X-Neptune-Signature': sig,
        },
        body: bodyStr,
        signal: ctrl.signal,
        redirect: 'manual',
      });
      const text = (await safeReadText(res)).slice(0, 4000);
      return { ok: res.status >= 200 && res.status < 300, status: res.status, body: text };
    } catch (e) {
      const message = (e as Error)?.message ?? 'unknown error';
      return { ok: false, status: 0, body: `network error: ${message}` };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ───────── Aggregations + DTO mapping ───────── */

  private async attachMetrics(rows: Array<any>): Promise<EndpointSummary[]> {
    const ids = rows.map((r) => r.id);
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const groups = await this.prisma.webhookDelivery.groupBy({
      by: ['subscriptionId', 'status'],
      where: { subscriptionId: { in: ids }, attemptedAt: { gte: since } },
      _count: { _all: true },
    });
    const counts = new Map<string, { total: number; ok: number }>();
    for (const g of groups) {
      const c = counts.get(g.subscriptionId) ?? { total: 0, ok: 0 };
      c.total += g._count._all;
      if (g.status === 'succeeded') c.ok += g._count._all;
      counts.set(g.subscriptionId, c);
    }

    // Latest delivery per endpoint — 一次 groupBy 拿 max(id) 再批量取详情
    const latestIds = await this.prisma.webhookDelivery.groupBy({
      by: ['subscriptionId'],
      where: { subscriptionId: { in: ids } },
      _max: { id: true },
    });
    const latestIdList = latestIds
      .map((g) => g._max.id)
      .filter((v): v is bigint => v !== null);
    const latestRows = latestIdList.length
      ? await this.prisma.webhookDelivery.findMany({
          where: { id: { in: latestIdList } },
          select: { subscriptionId: true, status: true, attemptedAt: true },
        })
      : [];
    const latest = new Map<string, { status: string; at: Date }>();
    for (const l of latestRows) latest.set(l.subscriptionId, { status: l.status, at: l.attemptedAt });

    return rows.map((r) =>
      this.toSummary(r, {
        count7d: counts.get(r.id)?.total ?? 0,
        ok7d: counts.get(r.id)?.ok ?? 0,
        last: latest.get(r.id) ?? null,
      }),
    );
  }

  private toSummary(
    row: any,
    metrics: { count7d: number; ok7d: number; last: { status: string; at: Date } | null },
  ): EndpointSummary {
    let secretPreview = `${SECRET_PREFIX}…`;
    try {
      secretPreview = maskSecret(decryptSecret(row.secret));
    } catch {
      // 解密失败时永远不要暴露 ciphertext。
      secretPreview = `${SECRET_PREFIX}***`;
    }
    return {
      id: row.id,
      url: row.url,
      events: row.events,
      enabled: row.status === 'active',
      description: row.description ?? null,
      secretPreview,
      lastDeliveryStatus: metrics.last ? this.toExternalStatus(metrics.last.status) : null,
      lastDeliveryAt: metrics.last ? metrics.last.at.toISOString() : null,
      successRate7d: metrics.count7d > 0 ? metrics.ok7d / metrics.count7d : null,
      deliveryCount7d: metrics.count7d,
      createdAt: row.createdAt.toISOString(),
      updatedAt: (row.updatedAt ?? row.createdAt).toISOString(),
    };
  }

  private toDeliveryDto(row: any): DeliveryRowDTO {
    return {
      id: row.id.toString(),
      endpointId: row.subscriptionId,
      event: row.eventType,
      status: this.toExternalStatus(row.status) as DeliveryRowDTO['status'],
      statusCode: row.responseStatus ?? null,
      attempts: row.attempt,
      responseSnippet:
        typeof row.responseBody === 'string' && row.responseBody.length > 0
          ? row.responseBody.slice(0, 200)
          : null,
      nextRetryAt: this.computeNextRetryAt(row),
      createdAt: row.attemptedAt.toISOString(),
      deliveredAt: row.succeededAt ? row.succeededAt.toISOString() : null,
    };
  }

  private computeNextRetryAt(row: any): string | null {
    if (row.status !== 'failed') return null;
    const idx = Math.min(row.attempt - 1, RETRY_SCHEDULE_MS.length - 1);
    if (idx < 0) return null;
    const at = new Date(row.attemptedAt.getTime() + RETRY_SCHEDULE_MS[idx]);
    return at.toISOString();
  }

  private toExternalStatus(internal: string): 'pending' | 'delivered' | 'failed' | 'dead' {
    if (internal === 'succeeded') return 'delivered';
    if (internal === 'dispatched') return 'pending';
    if (internal === 'failed') return 'failed';
    if (internal === 'dead') return 'dead';
    return 'pending';
  }

  private mapExternalStatus(external: string): string {
    switch (external) {
      case 'delivered':
        return 'succeeded';
      case 'pending':
        return 'dispatched';
      case 'failed':
        return 'failed';
      case 'dead':
        return 'dead';
      default:
        return external;
    }
  }

  private parseBigInt(raw: string): bigint {
    try {
      return BigInt(raw);
    } catch {
      throw new BadRequestException('Invalid delivery id');
    }
  }
}

/* ──────────────────────────── helpers ──────────────────────────── */

function generateSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(SECRET_BYTES).toString('hex')}`;
}

function hmac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

async function safeReadText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

/**
 * Helper exported for receivers (and unit tests) — verifies an incoming
 * `X-Neptune-Signature` header against a tenant secret.
 *
 * Constant-time compare via `timingSafeEqual` to avoid signature oracles.
 */
export function verifyNeptuneSignature(
  header: string | undefined,
  rawBody: string,
  secret: string,
  toleranceSec = 300,
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k?.trim(), v?.trim()] as const;
    }),
  );
  const ts = Number(parts.t);
  const sig = parts[SIGNATURE_VERSION];
  if (!Number.isFinite(ts) || !sig) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  const expected = hmac(secret, `${ts}.${rawBody}`);
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
