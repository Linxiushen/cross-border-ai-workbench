'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FEATURES } from '@linkfox/shared';
import { OnboardingChecklist } from '@/components/onboarding/onboarding-checklist';
import { OnboardingBanner } from '@/components/onboarding/onboarding-banner';
import { PageContainer, PageHeader, SectionTitle, Chip } from '@/components/ui/primitives';
import { MetricCard, MetricGrid } from '@/components/ui/metric-card';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { SkeletonText } from '@/components/ui/skeleton';
import { getToken } from '@/lib/api';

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

type CostBucket = { day: string; costUsd: number; tokensIn: number; tokensOut: number; runs: number };
type Balance = { credits?: number; monthlySpendUsd?: number };
type QueueStats = { by_status?: Record<string, number>; total?: number };
type QueueMetricState = 'loading' | 'available' | 'restricted' | 'unavailable';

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
      amazon: Array.isArray(amz) && amz.length > 0,
      tiktok: Array.isArray(tt) && tt.length > 0,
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

      <OnboardingBanner />

      {/* ─── Hero metric tiles ─── */}
      <MetricGrid className="mt-2" aria-label="本周关键指标">
        <MetricCard
          label="本周成本"
          value={`$${kpis.cost.toFixed(2)}`}
          delta={weeklyDelta}
          loading={series === null}
        />
        <MetricCard
          label="Agent 运行"
          value={kpis.runs.toLocaleString()}
          supporting={`${kpis.tokens.toLocaleString()} tokens`}
          loading={series === null}
        />
        <MetricCard
          label="积分余额"
          value={balance?.credits != null ? balance.credits.toLocaleString() : '—'}
          supporting={balance?.monthlySpendUsd != null ? `本月 $${balance.monthlySpendUsd.toFixed(2)}` : undefined}
          loading={balance === null}
        />
        <MetricCard
          label="任务失败"
          value={queueMetricState === 'available' ? kpis.jobFailures.toLocaleString() : '—'}
          supporting={
            queueMetricState === 'restricted' ? (
              '管理员可查看'
            ) : queueMetricState === 'unavailable' ? (
              '暂时无法读取'
            ) : kpis.jobFailures > 0 ? (
              <Link href="/admin/queues" className="hover:text-claude-orange">
                查看队列 →
              </Link>
            ) : (
              '✨ 一切正常'
            )
          }
          tone={queueMetricState === 'available' && kpis.jobFailures > 0 ? 'warning' : 'default'}
          loading={queueMetricState === 'loading'}
        />
      </MetricGrid>

      {/* ─── Integrations row ─── */}
      <section className="mt-6">
        <div className="bg-white border border-cream-400/60 rounded-2xl p-5">
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="font-serif text-base text-ink-900 tracking-tightish">集成状态</h2>
            <Link
              href="/settings/integrations"
              className="text-xs text-claude-orange hover:underline"
            >
              管理 →
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <IntegrationPill label="Amazon" status={integrations.amazon} href="/settings/integrations" />
            <IntegrationPill label="TikTok Shop" status={integrations.tiktok} href="/settings/integrations" />
            <IntegrationPill label="Stripe" status={integrations.stripe} href="/settings/subscription" />
            <IntegrationPill label="AI 大模型" status={integrations.anthropic} href="/settings/byok" />
          </div>
        </div>
      </section>

      {/* ─── Quick actions grid ─── */}
      <section className="mt-6">
        <SectionTitle title="快速操作" hint="一键开始最常用流程" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <QuickAction
            href="/chat"
            title="发起 Agent 对话"
            desc="自然语言驱动 30+ 工具"
            icon={<IconSpark />}
          />
          <QuickAction
            href="/opportunity-finder/new"
            title="提交选品扫描"
            desc="种子词 → 4 维评分 niche"
            icon={<IconCompass />}
          />
          <QuickAction
            href="/listing-studio"
            title="生成 Listing"
            desc="AI 草稿 + 合规审计"
            icon={<IconPen />}
          />
          <QuickAction
            href="/workflow-engine"
            title="编排工作流"
            desc="拖拽 DAG · 31 节点"
            icon={<IconFlow />}
          />
        </div>
      </section>

      <OnboardingChecklist />

      {/* ─── Weekly recap + Suggestions ─── */}
      <section className="mt-10 grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 bg-white border border-cream-400/60 rounded-2xl p-5">
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="font-serif text-base text-ink-900 tracking-tightish">本周回顾</h2>
            <span className="text-[10px] uppercase tracking-eyebrow text-ink-400">
              最近 7 天
            </span>
          </div>
          {series === null ? (
            <SkeletonText lines={4} />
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
                value={kpis.jobFailures > 0 ? `${kpis.jobFailures} 个待处理` : '✨ 0 个'}
                accent={kpis.jobFailures > 0 ? 'warn' : 'positive'}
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

        <div className="bg-white border border-cream-400/60 rounded-2xl p-5">
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="font-serif text-base text-ink-900 tracking-tightish">Neptune 建议</h2>
          </div>
          <div className="space-y-3">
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

      {/* ─── Image studio capability cards (existing) ─── */}
      <section className="mt-12">
        <SectionTitle
          title={t('imageHeading')}
          actions={<span className="text-xs text-ink-400">{t('capabilities', { count: FEATURES.length })}</span>}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {FEATURES.map((f) => (
            <Link
              key={f.code}
              href={`/studio?feature=${f.code}`}
              className="group relative block bg-white border border-cream-400/60 rounded-xl p-5 overflow-hidden
                         transition-all duration-200 ease-out
                         hover:border-claude-300 hover:-translate-y-[1px] hover:shadow-lift
                         focus-visible:outline-none focus-visible:shadow-ringClaude"
            >
              <div className="flex items-center justify-between mb-3">
                <Chip tone={CATEGORY_TONE[f.category] ?? 'neutral'}>{CATEGORY_LABEL[f.category]}</Chip>
                <ArrowMini />
              </div>
              <div className="font-serif text-lg text-ink-900 leading-snug">{f.label}</div>
              <div className="mt-2 text-xs text-ink-500">{t('defaultOutput', { count: f.defaultCount })}</div>
              <div aria-hidden className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500" />
            </Link>
          ))}
        </div>
      </section>

      <section className="mt-16">
        <SectionTitle title={t('aiHeading')} hint="对话式调度,一句话调度全部能力" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FeatureCard
            href="/chat"
            badge={t('live')}
            title={t('agentTitle')}
            desc={t('agentDesc')}
            icon={<SparkleIcon />}
          />
          <FeatureCard
            href="/chat"
            badge={t('live')}
            title={t('listingTitle')}
            desc={t('listingDesc')}
            icon={<DocAccentIcon />}
          />
        </div>
      </section>
    </PageContainer>
  );
}

/* ─── components ─── */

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
      className="group flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-cream-300 bg-cream-50/40 hover:bg-white hover:border-claude-300 transition-colors"
    >
      <span className="flex items-center gap-2 text-sm text-ink-900 font-medium truncate">
        <span className={`w-1.5 h-1.5 rounded-full ${dot}`} aria-hidden />
        {label}
      </span>
      <span className={`text-[11px] ${tone}`}>{stateLabel}</span>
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
      className="group relative bg-white border border-cream-400/60 rounded-xl p-4 hover:border-claude-300 hover:shadow-soft transition-all"
    >
      <div className="w-8 h-8 rounded-lg bg-claude-50 text-claude-orange flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
        {icon}
      </div>
      <div className="font-medium text-ink-900 text-sm">{title}</div>
      <div className="text-[11px] text-ink-500 mt-0.5 line-clamp-2">{desc}</div>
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
            className={`ml-2 text-[10px] ${delta > 0 ? 'text-red-600' : 'text-emerald-700'}`}
          >
            {delta > 0 ? '↑' : '↓'} {Math.abs(delta).toFixed(0)}%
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
  const bg = tone === 'orange' ? 'bg-claude-50 border-claude-200' : tone === 'blue' ? 'bg-blue-50 border-blue-200' : 'bg-emerald-50 border-emerald-200';
  return (
    <Link href={href} className={`group block ${bg} border rounded-xl p-3 hover:-translate-y-[1px] transition-transform`}>
      <div className="text-sm font-medium text-ink-900">{title}</div>
      <div className="text-[11px] text-ink-600 mt-0.5 line-clamp-2">{desc}</div>
      <div className="text-[11px] mt-1.5 text-claude-orange group-hover:underline">前往 →</div>
    </Link>
  );
}

function SkeletonRows() {
  return (
    <div className="space-y-2.5">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-4 rounded bg-cream-200 animate-pulse" style={{ width: `${90 - i * 10}%` }} />
      ))}
    </div>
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
      className="group relative block bg-white border border-cream-400/60 rounded-xl p-6 overflow-hidden
                 transition-all duration-200 ease-out
                 hover:border-claude-300 hover:-translate-y-[1px] hover:shadow-lift
                 focus-visible:outline-none focus-visible:shadow-ringClaude"
    >
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full rounded-full bg-claude-500 opacity-60 animate-ping"></span>
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-claude-500"></span>
          </span>
          {badge}
        </span>
        <div className="w-9 h-9 rounded-lg bg-claude-50 text-claude-orange flex items-center justify-center transition-transform duration-200 group-hover:scale-110">
          {icon}
        </div>
      </div>
      <h3 className="mt-3 font-serif text-xl text-ink-900 leading-snug">{title}</h3>
      <p className="mt-2 text-sm text-ink-600 leading-relaxed">{desc}</p>
      <div aria-hidden className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500" />
    </Link>
  );
}

function ArrowMini() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-ink-300 group-hover:text-claude-orange group-hover:translate-x-0.5 transition-all duration-200">
      <line x1="5" y1="12" x2="19" y2="12" />
      <polyline points="12 5 19 12 12 19" />
    </svg>
  );
}
function SparkleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 4 L13.5 10.5 L20 12 L13.5 13.5 L12 20 L10.5 13.5 L4 12 L10.5 10.5 Z" />
    </svg>
  );
}
function DocAccentIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M7 3 L7 21 L19 21 L19 7 L15 3 Z" />
      <path d="M15 3 L15 7 L19 7" />
      <line x1="10" y1="13" x2="16" y2="13" />
      <line x1="10" y1="16" x2="14" y2="16" />
    </svg>
  );
}
function IconSpark() {
  return <SparkleIcon />;
}
function IconCompass() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
    </svg>
  );
}
function IconPen() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 19l7-7 3 3-7 7-3-3z" />
      <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    </svg>
  );
}
function IconFlow() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="5" cy="6" r="2.2" />
      <circle cx="19" cy="6" r="2.2" />
      <circle cx="12" cy="18" r="2.2" />
      <path d="M5 8.2 L12 15.8 M19 8.2 L12 15.8" />
    </svg>
  );
}
