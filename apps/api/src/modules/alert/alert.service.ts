import { Injectable, Logger, Optional } from '@nestjs/common';
import { env } from '../../common/env';
import { PrismaService } from '../../common/prisma.service';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface AlertInput {
  /** 告警类型 key，用于 24h 去重。例: "webhook.dead-letter:sub:<id>" */
  dedupeKey: string;
  severity: AlertSeverity;
  title: string;
  body: string;
  /** 附加结构化字段（在 Slack block 里展示，邮件里也会附） */
  fields?: Record<string, string | number>;
  /** 强制忽略 dedupe（手动触发的告警） */
  force?: boolean;
  /**
   * 个性化收件人邮箱（不影响 Slack）。
   * 不传 = 用 ALERT_EMAIL_TO 全局兜底；传了 = 同时发给全局 + 此地址
   * 用法: tenant 软限触发时把 LlmBudget.notifyEmail 传进来，对应 owner 也收到通知
   */
  toEmail?: string;
  /**
   * 只发给 toEmail，跳过 ALERT_EMAIL_TO 全局兜底。
   * 用法: ops 自助"发给我自己"，不打扰其他 ops；同时跳过 Slack（局部通知）。
   */
  privateOnly?: boolean;
}

const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * AlertService — 内部告警出口
 *
 * 目标:
 *   1. 一个 send() 入口，自动选 Slack/Email/log
 *   2. dedupeKey + 24h 静默，避免一旦失败就疯狂刷消息
 *   3. 不抛错（告警失败不能影响业务）
 *
 * Slack 用 Incoming Webhook（不需要 SDK，POST JSON 即可）
 * Email 暂用 log（接 SES/Resend 是下一步）
 */
@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);
  private readonly recent = new Map<string, number>(); // dedupeKey → lastSentAt
  // 静默缓存：dedupeKey → expiresAt（避免每次 send 都打一次 DB）
  private silenceCache = new Map<string, { expiresAt: number; checkedAt: number }>();
  private readonly SILENCE_CACHE_MS = 30_000;

  // @Optional() —— 让单测可以裸 new；同时 DI 启动顺序问题不会卡死
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async send(input: AlertInput): Promise<{ sent: boolean; reason?: string }> {
    // 1) 手动静默检查（admin 主动按下"24h 静默"按钮）
    if (!input.force && await this.isSilenced(input.dedupeKey)) {
      this.persist(input, { sent: false, deduped: false, sinks: [], silenced: true });
      return { sent: false, reason: 'silenced' };
    }

    if (!input.force) {
      const last = this.recent.get(input.dedupeKey);
      if (last && Date.now() - last < DEDUPE_TTL_MS) {
        this.persist(input, { sent: false, deduped: true, sinks: [] });
        return { sent: false, reason: 'deduped' };
      }
    }
    this.recent.set(input.dedupeKey, Date.now());
    this.pruneRecent();

    // 总是 log（兜底）
    this.logger.warn(
      `[ALERT ${input.severity}] ${input.title} :: ${input.body} :: ${JSON.stringify(input.fields ?? {})}`,
    );

    const e = env();
    const sinks: string[] = ['log'];
    const promises: Promise<unknown>[] = [];
    // privateOnly: 跳过 Slack 和 全局邮箱兜底，只发给 toEmail
    if (!input.privateOnly && e.ALERT_SLACK_WEBHOOK_URL) {
      sinks.push('slack');
      promises.push(this.postSlack(e.ALERT_SLACK_WEBHOOK_URL, input));
    }
    // 邮件接收人去重：全局 + 个性化收件人合并，避免给同一邮箱发两份
    const emailRecipients = new Set<string>();
    if (!input.privateOnly && e.ALERT_EMAIL_TO) emailRecipients.add(e.ALERT_EMAIL_TO);
    if (input.toEmail) emailRecipients.add(input.toEmail);
    for (const to of emailRecipients) {
      sinks.push(`email:${to}`);
      promises.push(this.sendEmail(to, input));
    }
    if (promises.length === 0) {
      this.persist(input, { sent: false, deduped: false, sinks });
      return { sent: false, reason: 'no_sink_configured' };
    }

    // 不 await 单个失败的影响其他；总体不抛
    const results = await Promise.allSettled(promises);
    const anyFailed = results.some((r) => r.status === 'rejected');
    const errorDetail = anyFailed
      ? results
          .map((r, i) => (r.status === 'rejected' ? `${sinks[i + 1]}: ${(r as any).reason?.message ?? r}` : null))
          .filter(Boolean)
          .join(' | ')
      : undefined;
    this.persist(input, { sent: !anyFailed, deduped: false, sinks, errorDetail });
    return { sent: true };
  }

  /** 历史查询，admin UI 看告警面板用 */
  async history(opts: { limit?: number; severity?: AlertSeverity; dedupeKey?: string } = {}) {
    if (!this.prisma) return [];
    const rows = await this.prisma.alertLog.findMany({
      where: {
        ...(opts.severity ? { severity: opts.severity } : {}),
        ...(opts.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
      },
      orderBy: { id: 'desc' },
      take: Math.min(opts.limit ?? 100, 500),
    });
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }

  /**
   * 噪点分析：最近 N 天最高频的 dedupeKey，按 severity 切片。
   * 用来发现"哪些告警在被一直触发但又被 dedupe 静默掉" —— 这是 ops 真正想看的，
   * 不然 inbox 里只看到第一条，背后可能已经堆了 200 条同类。
   */
  async noisiest(daysWindow = 7, limit = 20) {
    if (!this.prisma) return { days: daysWindow, items: [] };
    const since = new Date(Date.now() - daysWindow * 86400_000);
    const rows = await this.prisma.alertLog.groupBy({
      by: ['dedupeKey', 'severity'],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
      orderBy: { _count: { dedupeKey: 'desc' } },
      take: Math.min(limit, 100),
    });

    // groupBy 不能 SUM boolean，再单独算 deduped 数
    const out: Array<{ dedupeKey: string; severity: string; total: number; deduped: number; delivered: number }> = [];
    for (const r of rows) {
      const dedupedCount = await this.prisma.alertLog.count({
        where: {
          dedupeKey: r.dedupeKey,
          severity: r.severity,
          deduped: true,
          createdAt: { gte: since },
        },
      });
      out.push({
        dedupeKey: r.dedupeKey,
        severity: r.severity,
        total: r._count._all,
        deduped: dedupedCount,
        delivered: r._count._all - dedupedCount,
      });
    }
    return { days: daysWindow, items: out };
  }

  /**
   * 重发某条历史告警 —— 取出原 row 的内容，强制重新发送（绕过 dedupe）。
   * 用于：邮件被收件方误判垃圾 / Slack 服务一度挂掉时的补救。新建独立 log 行，原 row 不动。
   */
  async redeliver(id: string): Promise<{ sent: boolean; reason?: string }> {
    if (!this.prisma) throw new Error('prisma not available');
    const row = await this.prisma.alertLog.findUnique({ where: { id: BigInt(id) } });
    if (!row) return { sent: false, reason: 'not_found' };
    return this.send({
      dedupeKey: `redeliver:${row.dedupeKey}`,
      severity: row.severity as AlertSeverity,
      title: `[Redeliver] ${row.title}`,
      body: row.body,
      fields: (row.fields ?? {}) as Record<string, string | number>,
      force: true,
    });
  }

  // ───── Silence (manual mute) ─────

  private async isSilenced(dedupeKey: string): Promise<boolean> {
    if (!this.prisma) return false;
    const now = Date.now();
    const cached = this.silenceCache.get(dedupeKey);
    if (cached && now - cached.checkedAt < this.SILENCE_CACHE_MS) {
      return cached.expiresAt > now;
    }
    const row = await this.prisma.alertSilence
      .findUnique({ where: { dedupeKey } })
      .catch(() => null);
    const expiresAt = row && row.expiresAt.getTime() > now ? row.expiresAt.getTime() : 0;
    this.silenceCache.set(dedupeKey, { expiresAt, checkedAt: now });
    return expiresAt > now;
  }

  async silence(input: {
    dedupeKey: string;
    durationMinutes?: number;
    reason?: string;
    silencedBy?: string;
  }) {
    if (!this.prisma) throw new Error('prisma not available');
    const durationMinutes = Math.min(input.durationMinutes ?? 1440, 7 * 1440); // 上限 7 天
    const expiresAt = new Date(Date.now() + durationMinutes * 60_000);
    const row = await this.prisma.alertSilence.upsert({
      where: { dedupeKey: input.dedupeKey },
      create: {
        dedupeKey: input.dedupeKey,
        reason: input.reason ?? null,
        silencedBy: input.silencedBy ?? null,
        expiresAt,
      },
      update: {
        reason: input.reason ?? null,
        silencedBy: input.silencedBy ?? null,
        expiresAt,
      },
    });
    this.silenceCache.delete(input.dedupeKey); // 立即失效缓存
    return row;
  }

  async unsilence(dedupeKey: string) {
    if (!this.prisma) throw new Error('prisma not available');
    await this.prisma.alertSilence.delete({ where: { dedupeKey } }).catch(() => {});
    this.silenceCache.delete(dedupeKey);
    return { unsilenced: true };
  }

  async listSilences() {
    if (!this.prisma) return [];
    const now = new Date();
    return this.prisma.alertSilence.findMany({
      where: { expiresAt: { gt: now } },
      orderBy: { expiresAt: 'asc' },
    });
  }

  /** 清理 N 天前的 alert_log。cron 每天调一次。 */
  async purgeOld(retentionDays = 30): Promise<{ deleted: number }> {
    if (!this.prisma) return { deleted: 0 };
    const cutoff = new Date(Date.now() - retentionDays * 86400_000);
    const r = await this.prisma.alertLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
    if (r.count > 0) this.logger.log(`AlertLog purge: deleted ${r.count} rows older than ${retentionDays}d`);
    return { deleted: r.count };
  }

  private persist(
    input: AlertInput,
    meta: { sent: boolean; deduped: boolean; sinks: string[]; errorDetail?: string; silenced?: boolean },
  ) {
    if (!this.prisma) return;
    // silenced 信息塞进 fields，alert_log schema 不变（避免再加一列）
    const fields = { ...(input.fields ?? {}) } as Record<string, any>;
    if (meta.silenced) fields._silenced = true;
    this.prisma.alertLog
      .create({
        data: {
          dedupeKey: input.dedupeKey,
          severity: input.severity,
          title: input.title,
          body: input.body,
          fields: fields as any,
          sinks: meta.sinks,
          sent: meta.sent,
          deduped: meta.deduped,
          force: !!input.force,
          errorDetail: meta.errorDetail ?? null,
        },
      })
      .catch((e) => this.logger.warn(`alert_log persist failed: ${e.message}`));
  }

  private async postSlack(url: string, input: AlertInput): Promise<void> {
    const emoji =
      input.severity === 'critical' ? ':rotating_light:' : input.severity === 'warning' ? ':warning:' : ':information_source:';
    const fieldsBlock = input.fields
      ? Object.entries(input.fields).map(([k, v]) => ({ type: 'mrkdwn', text: `*${k}:* ${v}` }))
      : [];
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: `${emoji} ${input.title}` } },
      { type: 'section', text: { type: 'mrkdwn', text: input.body } },
      ...(fieldsBlock.length ? [{ type: 'section', fields: fieldsBlock }] : []),
      {
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: `severity: \`${input.severity}\`  ·  dedupe: \`${input.dedupeKey}\`  ·  ${new Date().toISOString()}` },
        ],
      },
    ];

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocks }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        this.logger.error(`Slack alert HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
    } catch (e: any) {
      this.logger.error(`Slack alert failed: ${e.message}`);
    } finally {
      clearTimeout(t);
    }
  }

  private async sendEmail(to: string, input: AlertInput): Promise<void> {
    const e = env();
    const subject = `[${input.severity.toUpperCase()}] ${input.title}`;
    const html = renderEmailHtml(input);
    const text = renderEmailText(input);

    if (e.ALERT_EMAIL_PROVIDER === 'resend' && e.ALERT_RESEND_API_KEY) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${e.ALERT_RESEND_API_KEY}`,
          },
          body: JSON.stringify({
            from: e.ALERT_EMAIL_FROM,
            to: [to],
            subject,
            html,
            text,
          }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          this.logger.error(`Resend HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        }
      } catch (e: any) {
        this.logger.error(`Resend send failed: ${e.message}`);
      } finally {
        clearTimeout(t);
      }
      return;
    }

    // fallback: 仅日志（也是 default）
    this.logger.warn(`[email→${to}] ${subject}\n${text}`);
  }

  private pruneRecent() {
    if (this.recent.size < 1000) return;
    const cutoff = Date.now() - DEDUPE_TTL_MS;
    for (const [k, t] of this.recent) if (t < cutoff) this.recent.delete(k);
  }
}

// ---- email renderers ----

function renderEmailText(input: AlertInput): string {
  const lines: string[] = [
    input.title,
    '',
    input.body,
  ];
  if (input.fields) {
    lines.push('', '---');
    for (const [k, v] of Object.entries(input.fields)) lines.push(`${k}: ${v}`);
  }
  lines.push('', `severity: ${input.severity}`, `dedupe: ${input.dedupeKey}`, new Date().toISOString());
  return lines.join('\n');
}

function renderEmailHtml(input: AlertInput): string {
  const color =
    input.severity === 'critical' ? '#dc2626' : input.severity === 'warning' ? '#d97706' : '#2563eb';
  const fieldsRows = input.fields
    ? Object.entries(input.fields)
        .map(
          ([k, v]) =>
            `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;font-size:13px">${escapeHtml(k)}</td><td style="padding:4px 0;font-family:ui-monospace,monospace;font-size:13px">${escapeHtml(String(v))}</td></tr>`,
        )
        .join('')
    : '';
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,sans-serif;background:#f9fafb;padding:24px;color:#111827">
    <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb">
      <div style="background:${color};color:#fff;padding:14px 20px;font-weight:600;font-size:14px">${input.severity.toUpperCase()}</div>
      <div style="padding:20px">
        <h1 style="margin:0 0 12px;font-size:18px">${escapeHtml(input.title)}</h1>
        <div style="white-space:pre-wrap;color:#374151;font-size:14px;line-height:1.55">${escapeHtml(input.body)}</div>
        ${fieldsRows ? `<table style="margin-top:16px;border-collapse:collapse">${fieldsRows}</table>` : ''}
        <div style="margin-top:20px;padding-top:14px;border-top:1px solid #e5e7eb;color:#9ca3af;font-size:11px">
          dedupe: <code>${escapeHtml(input.dedupeKey)}</code> · ${new Date().toISOString()}
        </div>
      </div>
    </div>
  </body></html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
