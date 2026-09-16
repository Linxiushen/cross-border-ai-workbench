'use client';

/**
 * TriggerEditor —— 在节点配置面板里编辑触发器(只面向 manual_input / 起点节点).
 *
 * 4 种触发器:
 *   - manual    手动执行
 *   - cron      定时表达式(stream B 用 cron-parser 解析, 这里只展示)
 *   - webhook   带 secret 的入站 webhook
 *   - event     订阅内部 notification 事件
 *
 * Cron 部分给一组常用 preset(每小时/每天/每工作日早 9 点/每周一 9 点)外加自由表达式.
 */

import { useState } from 'react';

export type TriggerKind = 'manual' | 'cron' | 'webhook' | 'event';

export interface TriggerConfig {
  kind: TriggerKind;
  /** cron 表达式 */
  cron?: string;
  /** cron timezone(IANA) */
  timezone?: string;
  /** webhook secret(只读展示, 真正生成由后端) */
  webhookSecret?: string;
  /** event 名 */
  eventName?: string;
}

const CRON_PRESETS: Array<{ label: string; cron: string; hint?: string }> = [
  { label: '每 5 分钟', cron: '*/5 * * * *' },
  { label: '每小时整点', cron: '0 * * * *' },
  { label: '每天 9:00', cron: '0 9 * * *', hint: 'UTC 时区' },
  { label: '每工作日 9:00', cron: '0 9 * * 1-5' },
  { label: '每周一 9:00', cron: '0 9 * * 1' },
  { label: '每月 1 号 0:00', cron: '0 0 1 * *' },
];

interface Props {
  value: TriggerConfig;
  onChange: (next: TriggerConfig) => void;
  disabled?: boolean;
  /** webhook 接收 URL(由后端 stream B 暴露) */
  webhookBaseUrl?: string;
}

export function TriggerEditor({ value, onChange, disabled, webhookBaseUrl }: Props) {
  const setKind = (kind: TriggerKind) => onChange({ ...value, kind });

  return (
    <div className="space-y-3">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">触发方式</div>

      <div className="flex flex-wrap gap-1.5">
        {(['manual', 'cron', 'webhook', 'event'] as TriggerKind[]).map((k) => (
          <button
            type="button" key={k}
            disabled={disabled}
            onClick={() => setKind(k)}
            className={
              'text-[11px] px-2.5 py-1 rounded-full border transition-colors disabled:opacity-50 ' +
              (value.kind === k
                ? 'border-claude-orange bg-claude-50 text-claude-700'
                : 'border-cream-400 bg-white text-ink-600 hover:border-ink-300')
            }
          >
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>

      {value.kind === 'cron' && (
        <CronEditor value={value} onChange={onChange} disabled={disabled} />
      )}
      {value.kind === 'webhook' && (
        <WebhookEditor value={value} disabled={disabled} baseUrl={webhookBaseUrl} />
      )}
      {value.kind === 'event' && (
        <EventEditor value={value} onChange={onChange} disabled={disabled} />
      )}
      {value.kind === 'manual' && (
        <div className="text-[11px] text-ink-500 bg-cream-50 rounded px-2 py-1.5">
          手动模式 —— 用户在工作流页面点击 ▶ 立即运行 触发.
        </div>
      )}
    </div>
  );
}

const KIND_LABEL: Record<TriggerKind, string> = {
  manual: '手动', cron: '定时', webhook: 'Webhook', event: '内部事件',
};

function CronEditor({ value, onChange, disabled }: { value: TriggerConfig; onChange: (v: TriggerConfig) => void; disabled?: boolean }) {
  const cron = value.cron ?? '0 9 * * *';
  const ok = validateCron(cron);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1.5">
        {CRON_PRESETS.map((p) => (
          <button
            type="button" key={p.cron}
            disabled={disabled}
            onClick={() => onChange({ ...value, cron: p.cron })}
            className={
              'text-left text-[11px] px-2 py-1 rounded border transition-colors disabled:opacity-50 ' +
              (cron === p.cron
                ? 'border-claude-orange bg-claude-50/60'
                : 'border-cream-400 bg-white hover:border-ink-300')
            }
            title={p.hint}
          >
            <span className="font-medium">{p.label}</span>
            <span className="ml-1 text-ink-400 font-mono">{p.cron}</span>
          </button>
        ))}
      </div>

      <label className="block text-[11px] text-ink-600">Cron 表达式</label>
      <input
        value={cron}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, cron: e.target.value })}
        placeholder="分 时 日 月 星期 (例 0 9 * * 1-5)"
        className={
          'w-full font-mono text-sm px-2.5 py-1.5 border rounded outline-none ' +
          (ok ? 'border-ink-200 focus:border-claude-orange' : 'border-red-400 bg-red-50') +
          ' disabled:bg-cream-100'
        }
      />
      <div className="text-[10px] text-ink-400">
        {ok ? cronHuman(cron) : '格式错误 —— 5 段(分 时 日 月 星期), 支持 * / , -'}
      </div>

      <label className="block text-[11px] text-ink-600 mt-2">时区</label>
      <select
        value={value.timezone ?? 'UTC'}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, timezone: e.target.value })}
        className="w-full text-sm px-2.5 py-1.5 border border-ink-200 rounded outline-none focus:border-claude-orange disabled:bg-cream-100"
      >
        <option value="UTC">UTC</option>
        <option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</option>
        <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
        <option value="America/New_York">America/New_York (ET)</option>
        <option value="Europe/London">Europe/London</option>
        <option value="Europe/Berlin">Europe/Berlin (CET)</option>
      </select>
    </div>
  );
}

function WebhookEditor({ value, disabled, baseUrl }: { value: TriggerConfig; disabled?: boolean; baseUrl?: string }) {
  const secret = value.webhookSecret ?? '(保存后由后端生成)';
  const url = baseUrl && value.webhookSecret
    ? `${baseUrl.replace(/\/$/, '')}/api/v1/workflow-engine/webhooks/${value.webhookSecret}`
    : null;
  const [copied, setCopied] = useState(false);

  return (
    <div className="space-y-2">
      <div className="text-[11px] text-ink-500 bg-cream-50 rounded px-2 py-1.5">
        外部系统对 URL 发 POST(JSON body), 经过 HMAC 校验后触发工作流;<br/>
        body 会注入到 inputs 字段, headers 进 inputs._headers.
      </div>
      <div>
        <label className="block text-[11px] text-ink-600 mb-0.5">Webhook URL</label>
        <div className="flex gap-1">
          <input
            readOnly disabled={disabled}
            value={url ?? '(保存后由后端生成)'}
            className="flex-1 font-mono text-[11px] px-2 py-1.5 border border-ink-200 rounded bg-cream-50 outline-none"
          />
          {url && (
            <button
              type="button"
              onClick={async () => {
                try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* no clipboard */ }
              }}
              className="text-[11px] px-2 py-1.5 border border-cream-400 rounded bg-white hover:border-ink-300"
            >{copied ? '已复制' : '复制'}</button>
          )}
        </div>
      </div>
      <div>
        <label className="block text-[11px] text-ink-600 mb-0.5">签名密钥(HMAC-SHA256)</label>
        <input
          readOnly disabled={disabled}
          value={secret}
          className="w-full font-mono text-[11px] px-2 py-1.5 border border-ink-200 rounded bg-cream-50 outline-none"
        />
      </div>
    </div>
  );
}

function EventEditor({ value, onChange, disabled }: { value: TriggerConfig; onChange: (v: TriggerConfig) => void; disabled?: boolean }) {
  const COMMON_EVENTS = [
    'order.created', 'order.refunded', 'inventory.low',
    'listing.published', 'review.negative', 'ppc.budget_breach',
  ];
  return (
    <div className="space-y-2">
      <label className="block text-[11px] text-ink-600">订阅事件名</label>
      <input
        value={value.eventName ?? ''}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, eventName: e.target.value })}
        placeholder="order.refunded"
        className="w-full font-mono text-sm px-2.5 py-1.5 border border-ink-200 rounded outline-none focus:border-claude-orange disabled:bg-cream-100"
      />
      <div className="flex flex-wrap gap-1">
        {COMMON_EVENTS.map((ev) => (
          <button
            type="button" key={ev}
            disabled={disabled}
            onClick={() => onChange({ ...value, eventName: ev })}
            className="text-[10px] font-mono px-1.5 py-0.5 border border-cream-400 rounded bg-white hover:border-ink-300 disabled:opacity-50"
          >
            {ev}
          </button>
        ))}
      </div>
      <div className="text-[10px] text-ink-400">
        匹配后整个事件 payload 注入到 inputs.event.
      </div>
    </div>
  );
}

// ─── tiny cron preview ───

function validateCron(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return parts.every((p, i) => validatePart(p, ranges[i][0], ranges[i][1]));
}

function validatePart(p: string, min: number, max: number): boolean {
  if (p === '*') return true;
  return p.split(',').every((seg) => {
    const m = seg.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) return false;
    if (m[1] === '*') return true;
    const [a, b] = m[1].split('-').map(Number);
    if (a < min || a > max) return false;
    if (b !== undefined && (b < a || b > max)) return false;
    return true;
  });
}

function cronHuman(expr: string): string {
  const [min, hour, dom, mon, dow] = expr.trim().split(/\s+/);
  if (min === '0' && hour === '*' && dom === '*' && mon === '*' && dow === '*') return '每小时整点';
  if (min.startsWith('*/') && hour === '*') return `每 ${min.slice(2)} 分钟`;
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && mon === '*' && dow === '*') return `每天 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dow === '1-5') return `每工作日 ${hour}:${min.padStart(2, '0')}`;
  return '自定义节奏';
}
