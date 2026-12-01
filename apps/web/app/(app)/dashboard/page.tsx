'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, Bot, Compass, FileText, Sparkles, Workflow } from 'lucide-react';
import { FEATURES } from '@linkfox/shared';
import { OnboardingChecklist } from '@/components/onboarding/onboarding-checklist';
import { PageContainer, PageHeader, SectionTitle, Chip } from '@/components/ui/primitives';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { SkeletonText } from '@/components/ui/skeleton';
import { getToken } from '@/lib/api';
import { cn } from '@/lib/cn';

const CATEGORY_LABEL: Record<string, string> = {
  product: '商品',
  model: '模特',
  video: '视频',
  creative: '创意',
};
const CATEGORY_TONE: Record<string, 'orange' | 'success' | 'warn' | 'neutral'> = {
  product: 'orange',
  model: 'neutral',
  video: 'warn',
  creative: 'success',
};
const CATEGORY_SURFACE: Record<string, string> = { product: 'tone-peach', model: 'tone-lavender', video: 'tone-butter', creative: 'tone-mint' };

type CostBucket = { day: string; costUsd: number; tokensIn: number; tokensOut: number; runs: number };
type Balance = { credits?: number; monthlySpendUsd?: number };
type QueueStats = { by_status?: Record<string, number>; total?: number };
type QueueMetricState = 'loading' | 'available' | 'restricted' | 'unavailable';
type ResourceMetricState = 'loading' | 'available' | 'unavailable';

async function jget<T>(path: string): Promise<T | null> {
  const token = getToken();
  if (!token) return null;
  try {
    const r = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    return r.json();
  } catch {
    return null;
  }
}

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const t = useTranslations('dashboard');
  const [series, setSeries] = useState<CostBucket[] | null>(null);
  const [balance, setBalance] = useState<Balance | null>(null);
  const [seriesMetricState, setSeriesMetricState] = useState<ResourceMetricState>('loading');
  const [balanceMetricState, setBalanceMetricState] = useState<ResourceMetricState>('loading');
  const [queueStats, setQueueStats] = useState<QueueStats | null>(null);
  const [queueMetricState, setQueueMetricState] = useState<QueueMetricState>('loading');
  const [integrations, setIntegrations] = useState<Record<string, boolean | 'unknown'>>({
    amazon: 'unknown',
    tiktok: 'unknown',
    stripe: 'unknown',
    anthropic: 'unknown',
  });

  const load = useCallback(async () => {
    // queue/stats is admin-only → only call it for admins, else every normal
    // user gets a 403 + console error on the landing page.
    const me = await jget<{ isAdmin?: boolean }>('/api/v1/auth/me');
    const [s, b, q] = await Promise.all([
      jget<CostBucket[]>('/api/v1/agent/traces/cost-series?days=7'),
      jget<Balance>('/api/v1/billing/balance'),
      me?.isAdmin ? jget<QueueStats>('/api/v1/admin/queue/stats') : Promise.resolve(null),
    ]);
    setSeries(s);
    setBalance(b);
    setSeriesMetricState(s ? 'available' : 'unavailable');
    setBalanceMetricState(b ? 'available' : 'unavailable');
    setQueueStats(q);
    setQueueMetricState(
      me?.isAdmin === true ? (q ? 'available' : 'unavailable') : me ? 'restricted' : 'unavailable',
    );
    // best-effort integration probes
    const [amz, tt] = await Promise.all([
      jget<any[]>('/api/v1/amazon-sp/accounts'),
      jget<any[]>('/api/v1/tiktok/shops'),
    ]);
    setIntegrations({
      amazon: amz === null ? 'unknown' : amz.length > 0,
      tiktok: tt === null ? 'unknown' : tt.length > 0,
      stripe: typeof window !== 'undefined' && (window as any).__STRIPE_OK__ !== undefined ? !!(window as any).__STRIPE_OK__ : 'unknown',
      anthropic: 'unknown',
    });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const kpis = useMemo(() => {
    let cost = 0;
    let runs = 0;
    let tokens = 0;
    if (series) for (const b of series) {
      cost += b.costUsd || 0;
      runs += b.runs || 0;
      tokens += (b.tokensIn || 0) + (b.tokensOut || 0);
    }
    const failed = queueStats?.by_status?.failed ?? 0;
    const dead = queueStats?.by_status?.dead ?? 0;
    return { cost, runs, tokens, jobFailures: failed + dead };
  }, [series, queueStats]);

  const weeklyDelta = useMemo(() => {
    if (!series || series.length < 6) return null;
    const recent = series.slice(-3);
    const prior = series.slice(-6, -3);
    const sum = (xs: CostBucket[]) => xs.reduce((s, b) => s + (b.costUsd || 0), 0);
    const a = sum(recent);
    const b = sum(prior);
    if (b === 0) return null;
    return ((a - b) / b) * 100;
  }, [series]);

  return (
    <PageContainer width="wide">
      <PageHeader eyebrow="Workspace" title={t('welcome')} subtitle={t('subtitle')} />

      <section aria-labelledby="dashboard-status">
        <SectionTitle
          title={<span id="dashboard-status">当前状态</span>}
          hint="近 7 天运行、成本与账户可用性"
          actions={(
            <Link href="/traces" className="inline-flex items-center gap-1 text-xs text-ink-500 hover:text-ink-900">
              查看运行记录 <ArrowRight size={13} aria-hidden />
            </Link>
          )}
        />
        <div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatusMetric
              label="本周成本"
              surface="tone-lavender"
              value={seriesMetricState === 'available' ? `$${kpis.cost.toFixed(2)}` : '—'}
              delta={weeklyDelta}
              supporting={seriesMetricState === 'unavailable' ? '暂时无法读取' : undefined}
              loading={seriesMetricState === 'loading'}
            />
            <StatusMetric
              label="Agent 运行"
              surface="tone-mint"
              value={seriesMetricState === 'available' ? kpis.runs.toLocaleString() : '—'}
              supporting={
                seriesMetricState === 'available'
                  ? `${kpis.tokens.toLocaleString()} tokens`
                  : seriesMetricState === 'unavailable'
                    ? '暂时无法读取'
                    : undefined
              }
              loading={seriesMetricState === 'loading'}
            />
            <StatusMetric
              label="积分余额"
              surface="tone-butter"
              value={
                balanceMetricState === 'available' && balance?.credits != null
                  ? balance.credits.toLocaleString()
                  : '—'
              }
              supporting={
                balanceMetricState === 'unavailable'
                  ? '暂时无法读取'
                  : balance?.monthlySpendUsd != null
                    ? `本月 $${balance.monthlySpendUsd.toFixed(2)}`
                    : undefined
              }
              loading={balanceMetricState === 'loading'}
            />
            <StatusMetric
              label="任务异常"
              surface="tone-peach"
              value={queueMetricState === 'available' ? kpis.jobFailures.toLocaleString() : '—'}
              supporting={
                queueMetricState === 'restricted' ? (
                  '管理员可查看'
                ) : queueMetricState === 'unavailable' ? (
                  '暂时无法读取'
                ) : kpis.jobFailures > 0 ? (
                  <Link href="/admin/queues" className="hover:text-amber-800">
                    查看队列
                  </Link>
                ) : (
                  '运行正常'
                )
              }
              tone={queueMetricState === 'available' && kpis.jobFailures > 0 ? 'warning' : 'default'}
              loading={queueMetricState === 'loading'}
            />
          </div>
        </div>
      </section>

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <section>
          <SectionTitle title="快速开始" hint="直接进入最常用的工作流" />
          <div className="grid gap-3 sm:grid-cols-2">
            <QuickAction
              href="/chat"
              title="发起 Agent 对话"
              desc="自然语言驱动 30+ 工具"
              icon={<Sparkles size={16} aria-hidden />}
            />
            <QuickAction
              href="/opportunity-finder/new"
              title="提交选品扫描"
              desc="种子词 → 4 维评分 niche"
              icon={<Compass size={16} aria-hidden />}
            />
            <QuickAction
              href="/listing-studio"
              title="生成 Listing"
              desc="AI 草稿 + 合规审计"
              icon={<FileText size={16} aria-hidden />}
            />
            <QuickAction
              href="/workflow-engine"
              title="编排工作流"
              desc="拖拽 DAG · 31 节点"
              icon={<Workflow size={16} aria-hidden />}
            />
          </div>
        </section>

        <section>
          <SectionTitle
            title="集成与连接"
            hint="核心渠道的实时可用状态"
            actions={(
              <Link href="/settings/integrations" className="inline-flex items-center gap-1 text-xs text-ink-500 hover:text-ink-900">
                管理 <ArrowRight size={13} aria-hidden />
              </Link>
            )}
          />
          <div className="material-card space-y-1 p-3">
            <IntegrationPill label="Amazon" status={integrations.amazon} href="/settings/integrations" />
            <IntegrationPill label="TikTok Shop" status={integrations.tiktok} href="/settings/integrations" />
            <IntegrationPill label="Stripe" status={integrations.stripe} href="/settings/subscription" />
            <IntegrationPill label="AI 大模型" status={integrations.anthropic} href="/settings/byok" />
          </div>
        </section>
      </div>

      <div className="mt-8">
        <OnboardingChecklist />
      </div>

      <section className="material-card grid overflow-hidden p-3 lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <div className="p-3 sm:p-5">
          <SectionTitle title="本周回顾" hint="最近 7 天" />
          {seriesMetricState === 'loading' ? (
            <SkeletonText lines={4} />
          ) : seriesMetricState === 'unavailable' || series === null ? (
            <EmptyState
              variant="compact"
              icon={<EmptyInbox />}
              title="本周数据暂时无法读取"
              description="刷新页面后重试"
            />
          ) : series.length === 0 ? (
            <EmptyState
              variant="compact"
              icon={<EmptyInbox />}
              title="暂无数据"
              description="跑一次 Agent 对话开始累积本周指标"
              action={{ label: '去对话', href: '/chat' }}
            />
          ) : (
            <ul className="space-y-2.5 text-sm">
              <RecapRow
                label="总 Agent 调用"
                value={kpis.runs.toLocaleString()}
                accent={kpis.runs > 0 ? 'positive' : 'neutral'}
              />
              <RecapRow
                label="累计 cost"
                value={`$${kpis.cost.toFixed(2)}`}
                delta={weeklyDelta}
              />
              <RecapRow
                label="累计 tokens"
                value={kpis.tokens.toLocaleString()}
              />
              <RecapRow
                label="任务队列异常"
                value={
                  queueMetricState === 'available'
                    ? kpis.jobFailures > 0
                      ? `${kpis.jobFailures} 个待处理`
                      : '0 个'
                    : queueMetricState === 'restricted'
                      ? '管理员可查看'
                      : queueMetricState === 'loading'
                        ? '加载中'
                        : '暂时无法读取'
                }
                accent={
                  queueMetricState === 'available'
                    ? kpis.jobFailures > 0
                      ? 'warn'
                      : 'positive'
                    : 'neutral'
                }
              />
              <li className="flex items-center justify-between pt-2 border-t border-cream-200 mt-2">
                <span className="text-ink-500">完整时间线</span>
                <Link href="/traces" className="text-claude-orange hover:underline text-xs">
                  打开 traces →
                </Link>
              </li>
            </ul>
          )}
        </div>

        <div className="material-card tone-butter p-5">
          <SectionTitle title="建议操作" hint="可以继续完善的设置" />
          <div className="space-y-1">
            <Suggestion
              tone="orange"
              title="设置月度预算"
              desc="自动告警 + 月底预测，避免账单失控"
              href="/settings/budget"
            />
            <Suggestion
              tone="blue"
              title="开启 PAT 给 SDK 用"
              desc="用 @neptune-ai/sdk 接入,告别 JWT 过期"
              href="/settings/api-tokens"
            />
            <Suggestion
              tone="green"
              title="把 Neptune 接成 Claude 工具"
              desc="MCP server 让 Claude Desktop 用 30+ 工具"
              href="/settings/mcp-server"
            />
          </div>
        </div>
      </section>

      <section className="mt-8">
        <SectionTitle
          title={t('imageHeading')}
          actions={<span className="text-xs text-ink-400">{t('capabilities', { count: FEATURES.length })}</span>}
        />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {FEATURES.map((f) => (
            <Link
              key={f.code}
              href={`/studio?feature=${f.code}`}
              className="material-card group flex min-h-[92px] items-center gap-3 p-5 transition-colors hover:bg-cream-50 focus-visible:outline-none focus-visible:shadow-ringClaude"
            >
              <span className={cn('material-card flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-ink-600', CATEGORY_SURFACE[f.category])}><Sparkles size={17} aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-ink-900">{f.label}</span>
                  <Chip tone={CATEGORY_TONE[f.category] ?? 'neutral'}>{CATEGORY_LABEL[f.category]}</Chip>
                </div>
                <div className="mt-1 text-xs text-ink-500">{t('defaultOutput', { count: f.defaultCount })}</div>
              </div>
              <ArrowRight size={14} className="shrink-0 text-ink-300 transition-colors group-hover:text-ink-600" aria-hidden />
            </Link>
          ))}
        </div>
      </section>

      <section className="mt-8">
        <SectionTitle title={t('aiHeading')} hint="对话式调度,一句话调度全部能力" />
        <div className="grid gap-4 md:grid-cols-2">
          <FeatureCard
            href="/chat"
            badge={t('live')}
            title={t('agentTitle')}
            desc={t('agentDesc')}
            icon={<Bot size={17} aria-hidden />}
          />
          <FeatureCard
            href="/chat"
            badge={t('live')}
            title={t('listingTitle')}
            desc={t('listingDesc')}
            icon={<FileText size={17} aria-hidden />}
          />
        </div>
      </section>
    </PageContainer>
  );
}

/* ─── components ─── */

function StatusMetric({
  label,
  value,
  supporting,
  delta,
  loading,
  tone = 'default',
  surface,
}: {
  label: string;
  value: string;
  supporting?: React.ReactNode;
  delta?: number | null;
  loading: boolean;
  tone?: 'default' | 'warning';
  surface: string;
}) {
  return (
    <div
      className={cn(
        'material-card min-h-[148px] p-6',
        tone === 'warning' ? 'tone-butter' : surface,
      )}
    >
      <div className="text-xs font-medium text-ink-500">{label}</div>
      {loading ? (
        <SkeletonText lines={2} className="mt-3 max-w-36" />
      ) : (
        <>
          <div className="mt-4 flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[28px] font-semibold tracking-tight tabular-nums text-ink-900">{value}</span>
            {delta != null && (
              <span
                className={cn(
                  'shrink-0 text-[11px] font-medium tabular-nums',
                  delta > 0
                    ? 'text-red-600'
                    : delta < 0
                      ? 'text-emerald-700'
                      : 'text-ink-400',
                )}
              >
                {delta === 0 ? '0%' : `${delta > 0 ? '↑' : '↓'} ${Math.abs(delta).toFixed(0)}%`}
              </span>
            )}
          </div>
          {supporting && (
            <div className="mt-1 truncate text-xs text-ink-500">{supporting}</div>
          )}
        </>
      )}
    </div>
  );
}

function IntegrationPill({
  label,
  status,
  href,
}: {
  label: string;
  status: boolean | 'unknown';
  href: string;
}) {
  const dot =
    status === true
      ? 'bg-emerald-500'
      : status === false
      ? 'bg-cream-400'
      : 'bg-ink-200';
  const tone =
    status === true
      ? 'text-emerald-700'
      : status === false
      ? 'text-ink-500'
      : 'text-ink-400';
  const stateLabel = status === true ? '已连接' : status === false ? '未连接' : '—';
  return (
    <Link
      href={href}
      className="group flex min-h-12 items-center justify-between gap-3 rounded-2xl px-4 py-3 transition-colors hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude"
    >
      <span className="flex min-w-0 items-center gap-2 truncate text-sm font-medium text-ink-900">
        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dot)} aria-hidden />
        {label}
      </span>
      <span className={cn('material-inset shrink-0 rounded-full px-2.5 py-1 text-[10px]', tone)}>{stateLabel}</span>
    </Link>
  );
}

function QuickAction({
  href,
  title,
  desc,
  icon,
}: {
  href: string;
  title: string;
  desc: string;
  icon: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className="material-card group flex min-h-[104px] items-center gap-4 p-5 transition-colors hover:bg-cream-50 focus-visible:outline-none focus-visible:shadow-ringClaude"
    >
      <div className="material-card tone-lavender flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-ink-700">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-ink-900">{title}</div>
        <div className="mt-0.5 truncate text-xs text-ink-500">{desc}</div>
      </div>
      <ArrowRight
        size={14}
        className="shrink-0 text-ink-300 transition-colors group-hover:text-ink-600"
        aria-hidden
      />
    </Link>
  );
}

function RecapRow({
  label,
  value,
  delta,
  accent,
}: {
  label: string;
  value: string;
  delta?: number | null;
  accent?: 'positive' | 'warn' | 'neutral';
}) {
  const tone =
    accent === 'positive'
      ? 'text-emerald-700'
      : accent === 'warn'
      ? 'text-amber-700'
      : 'text-ink-900';
  return (
    <li className="flex items-center justify-between">
      <span className="text-ink-500">{label}</span>
      <span className={`tabular-nums font-medium ${tone}`}>
        {value}
        {delta != null && (
          <span
            className={cn(
              'ml-2 text-[10px]',
              delta > 0
                ? 'text-red-600'
                : delta < 0
                  ? 'text-emerald-700'
                  : 'text-ink-400',
            )}
          >
            {delta === 0 ? '0%' : `${delta > 0 ? '↑' : '↓'} ${Math.abs(delta).toFixed(0)}%`}
          </span>
        )}
      </span>
    </li>
  );
}

function Suggestion({
  tone,
  title,
  desc,
  href,
}: {
  tone: 'orange' | 'blue' | 'green';
  title: string;
  desc: string;
  href: string;
}) {
  const dot =
    tone === 'orange' ? 'bg-amber-500' : tone === 'blue' ? 'bg-ink-400' : 'bg-emerald-500';
  return (
    <Link
      href={href}
      className="group flex min-h-[76px] items-start gap-3 rounded-2xl px-3 py-4 transition-colors hover:bg-white/60 focus-visible:outline-none focus-visible:shadow-ringClaude"
    >
      <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', dot)} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink-900">{title}</span>
        <span className="mt-0.5 block text-xs leading-5 text-ink-500">{desc}</span>
      </span>
      <ArrowRight
        size={14}
        className="mt-0.5 shrink-0 text-ink-300 transition-colors group-hover:text-ink-600"
        aria-hidden
      />
    </Link>
  );
}

function FeatureCard({
  href,
  badge,
  title,
  desc,
  icon,
}: {
  href: string;
  badge: string;
  title: string;
  desc: string;
  icon: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className="material-card tone-lavender group flex min-h-[144px] items-start gap-4 p-6 transition-colors hover:bg-cream-50 focus-visible:outline-none focus-visible:shadow-ringClaude"
    >
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/85 text-ink-700 shadow-sm">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-claude-700">
          <span className="h-1.5 w-1.5 rounded-full bg-claude-500" aria-hidden />
          {badge}
        </span>
        <h3 className="mt-2 text-base font-semibold tracking-tight text-ink-900">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-ink-500">{desc}</p>
      </div>
      <ArrowRight
        size={14}
        className="mt-1 shrink-0 text-ink-300 transition-colors group-hover:text-ink-600"
        aria-hidden
      />
    </Link>
  );
}
