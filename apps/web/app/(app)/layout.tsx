'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { api, getToken, setToken } from '@/lib/api';
import { useBalanceStore } from '@/lib/balance-store';
import { NotificationBell } from '@/components/notification-bell';
import { useThemeBranding } from '@/components/theme-provider';
import { CommandPalette } from '@/components/command-palette';
import { RouteProgress, fireNavStart } from '@/components/route-progress';
import { WhatsNew } from '@/components/whats-new';

/** 导航按语义分组,带分区标题 —— 比 20 项平铺更清晰 */
const NAV_SECTIONS: ReadonlyArray<{ section: string; items: ReadonlyArray<{ href: string; key: string; adminOnly?: boolean }> }> = [
  {
    section: 'secWorkspace',
    items: [
      { href: '/chat', key: 'chat' },
      { href: '/dashboard', key: 'dashboard' },
      { href: '/studio', key: 'studio' },
    ],
  },
  {
    section: 'secAutomation',
    items: [
      { href: '/workflows', key: 'workflows' },
      { href: '/workflow-engine', key: 'workflowEngine' },
      { href: '/skills', key: 'skills' },
    ],
  },
  {
    section: 'secChannels',
    items: [
      { href: '/amazon', key: 'amazon' },
      { href: '/publish', key: 'publish' },
      { href: '/email', key: 'email' },
    ],
  },
  {
    section: 'secData',
    items: [
      { href: '/knowledge', key: 'knowledge' },
      { href: '/settings/memory', key: 'memory' },
      { href: '/settings/analytics', key: 'analytics' },
    ],
  },
  {
    section: 'secAITools',
    items: [
      { href: '/keyword-intel', key: 'keywordIntel' },
      { href: '/review-mining', key: 'reviewMining' },
      { href: '/ppc-autopilot', key: 'ppcAutopilot' },
      { href: '/opportunity-finder', key: 'opportunityFinder' },
      { href: '/profit-pulse', key: 'profitPulse' },
      { href: '/category-research', key: 'categoryResearch' },
      { href: '/listing-studio', key: 'listingStudio' },
      { href: '/tool-catalog', key: 'toolCatalog' },
      { href: '/tool-catalog/custom', key: 'customMcp' },
      { href: '/prompt-lab', key: 'promptLab' },
      { href: '/marketplace', key: 'marketplace' },
      { href: '/benchmark/arena', key: 'benchmarkArena' },
      { href: '/traces', key: 'traces' },
    ],
  },
  {
    section: 'secSettings',
    items: [
      { href: '/settings/integrations', key: 'integrations' },
      { href: '/settings/api-tokens', key: 'apiTokens' },
      { href: '/settings/byok', key: 'byok' },
      { href: '/settings/webhooks', key: 'webhooks' },
      { href: '/settings/mcp-server', key: 'mcpServer' },
      { href: '/settings/mcp-client', key: 'mcpClient' },
      { href: '/settings/ssh', key: 'sshHosts' },
      { href: '/settings/a2a', key: 'a2a' },
      { href: '/settings/approvals', key: 'approvals' },
      { href: '/settings/budget', key: 'budget' },
      { href: '/settings/chat-integrations', key: 'chatIntegrations' },
      { href: '/settings/subscription', key: 'subscription' },
      { href: '/settings/billing', key: 'billing' },
      { href: '/settings/quota', key: 'quota' },
      { href: '/settings/branding', key: 'branding' },
      { href: '/settings/sso', key: 'sso', adminOnly: true },
      { href: '/settings/audit', key: 'audit', adminOnly: true },
      { href: '/settings/compliance', key: 'compliance', adminOnly: true },
      { href: '/settings/privacy', key: 'privacy' },
      { href: '/settings/admin', key: 'admin', adminOnly: true },
      { href: '/eval', key: 'evalNav' },
      { href: '/api-docs', key: 'apiDocs' },
    ],
  },
  {
    section: 'secAdmin',
    items: [
      { href: '/admin/observability', key: 'adminObservability' },
      { href: '/admin/slo', key: 'adminSlo' },
      { href: '/admin/queues', key: 'adminQueues' },
      { href: '/admin/quotas', key: 'adminQuotas' },
      { href: '/admin/audit', key: 'adminAudit' },
      { href: '/admin/approvals', key: 'adminApprovals' },
    ],
  },
];

/**
 * BalancePill —— 左侧栏的余额药丸
 *  - changedKey 自增触发 `animate-fade-up` 重播 (key 变 → React 重挂 → 动画从 0 跑) + 一次 scale flash
 *  - credits < 200 时显示橙色低额警示环, 提示用户接近 0 (按 5000 = ¥5 的换算, 200 ≈ ¥0.2 剩余)
 *  - prefers-reduced-motion 时整段动画 CSS 自动收敛为颜色变化, 不抖
 */
function BalancePill({
  credits,
  changedKey,
  label,
  cta,
}: {
  credits: number | null;
  changedKey: number;
  label: string;
  cta: string;
}) {
  const low = credits !== null && credits < 200;
  return (
    <div
      className={`m-3 p-4 rounded-xl bg-gradient-to-br from-white to-cream-50 border shadow-soft text-sm shrink-0 relative overflow-hidden transition-all duration-300 ${
        low ? 'border-claude-300 ring-2 ring-claude-200/60' : 'border-cream-400'
      }`}
    >
      {/* 装饰:右上角一抹暖光 */}
      <div
        aria-hidden
        className="absolute -top-6 -right-6 w-16 h-16 rounded-full bg-claude-orange/10 blur-xl pointer-events-none"
      />
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium flex items-center justify-between">
        <span>{label}</span>
        {low && (
          <span className="text-claude-orange text-[9px] tracking-tightish normal-case" title="余额偏低">low</span>
        )}
      </div>
      {/* key=changedKey 让每次余额变化都触发动画重播 (React 重挂 div) */}
      <div
        key={changedKey}
        className="mt-1 font-serif text-2xl tracking-tightish tabular-nums motion-safe:animate-balance-flash"
        style={{ color: 'var(--brand-color)' }}
        aria-live="polite"
      >
        {credits === null ? '—' : credits.toLocaleString()}
      </div>
      <Link
        href="/settings/billing"
        className="mt-3 flex items-center justify-center gap-1.5 py-1.5 text-xs rounded-md border border-cream-400 text-ink-600 hover:border-claude-300 hover:text-claude-orange hover:bg-white transition-all duration-150"
      >
        {cta}
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <line x1="12" y1="19" x2="12" y2="5" />
          <polyline points="5 12 12 5 19 12" />
        </svg>
      </Link>
    </div>
  );
}

function Logo({ brand }: { brand: string }) {
  return (
    <Link href="/dashboard" className="inline-flex items-center gap-2 px-2 py-1">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
        <circle cx="12" cy="12" r="9" stroke="var(--brand-color)" strokeWidth="1.5" />
        <path d="M5 11.5C8 9 10 9 12 11.5C14 14 16 14 19 11.5" stroke="var(--brand-color)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="12" cy="12" r="1.4" fill="var(--brand-color)" />
      </svg>
      <span className="font-serif text-lg text-ink-900">{brand}</span>
    </Link>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations('nav');
  const tCommon = useTranslations('common');
  const branding = useThemeBranding();
  // credits 改为全局 store 拉取 —— 聊天 'done' 后由 balance-store.refetch() 自动同步
  const credits = useBalanceStore((s) => s.credits);
  const changedKey = useBalanceStore((s) => s.changedKey);
  const setStoreCredits = useBalanceStore((s) => s.setCredits);
  const resetStore = useBalanceStore((s) => s.reset);
  const [email, setEmail] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  // 路由切换时自动收起移动端抽屉
  useEffect(() => { setMobileOpen(false); }, [pathname]);

  // 全局预热:挂载后 idle 阶段把所有侧栏路由并发预编译,后续点击秒进
  useEffect(() => {
    const allHrefs = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href));
    const ric =
      (window as any).requestIdleCallback ??
      ((cb: () => void) => window.setTimeout(cb, 800));
    const handle = ric(() => {
      // stagger 80ms/项,避免一口气压垮 dev webpack
      allHrefs.forEach((href, i) => {
        window.setTimeout(() => router.prefetch(href), i * 80);
      });
    });
    return () => {
      const cancel = (window as any).cancelIdleCallback ?? window.clearTimeout;
      try { cancel(handle); } catch {}
    };
  }, [router]);

  useEffect(() => {
    if (!getToken()) {
      router.push('/login');
      return;
    }
    Promise.all([api.me(), api.balance()])
      .then(([me, bal]) => {
        setEmail(me.email);
        setIsAdmin(!!me.isAdmin);
        setStoreCredits(bal.credits);
      })
      .catch(() => {
        setToken(null);
        router.push('/login');
      });
  }, [router, setStoreCredits]);

  return (
    <div className="flex h-dvh min-h-0 overflow-hidden bg-cream-100">
      {/* 移动端顶栏（lg 以下显示） */}
      <header className="lg:hidden fixed top-0 inset-x-0 z-30 h-14 flex items-center justify-between px-4 bg-cream-200/95 backdrop-blur border-b border-cream-400/60">
        <button
          onClick={() => setMobileOpen(true)}
          aria-label="打开菜单"
          aria-expanded={mobileOpen}
          className="p-2 -ml-2 rounded-md hover:bg-cream-300/60 text-ink-700"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
        </button>
        <Logo brand={branding.brand} />
        <NotificationBell />
      </header>

      {/* 移动端抽屉遮罩 */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 bg-ink-900/40" onClick={() => setMobileOpen(false)} aria-hidden />
      )}

      <aside
        className={`z-50 flex min-h-0 w-64 shrink-0 flex-col border-r border-cream-400/60 bg-cream-200/70
          max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:shadow-xl max-lg:transition-transform max-lg:duration-200
          ${mobileOpen ? 'max-lg:translate-x-0' : 'max-lg:-translate-x-full'}`}
      >
        {/* 侧栏头部 Logo/通知/主题/语言 已按需移除；仅移动端抽屉保留一个关闭按钮 */}
        <div className="lg:hidden px-4 pt-3 flex justify-end shrink-0">
          <button
            onClick={() => setMobileOpen(false)}
            aria-label="关闭菜单"
            className="p-1.5 -mr-1 rounded-md hover:bg-cream-300/60 text-ink-600 text-lg leading-none"
          >
            ×
          </button>
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-3 pt-4">
          {NAV_SECTIONS.filter((sec) => sec.section !== 'secAdmin' || isAdmin).map((sec, si) => (
            <div key={sec.section} className={si === 0 ? '' : 'mt-4'}>
              <div className="px-3 pb-1 text-[10px] font-medium uppercase tracking-wider text-ink-400/80">
                {t(sec.section)}
              </div>
              <div className="space-y-0.5">
                {sec.items.filter((item) => !item.adminOnly || isAdmin).map((item) => {
                  // 精确匹配,避免 /settings 系列彼此误高亮;/workflows vs /workflow-engine 也要区分
                  const active = pathname === item.href || pathname?.startsWith(item.href + '/');
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      prefetch
                      aria-current={active ? 'page' : undefined}
                      onMouseEnter={() => { if (!active) router.prefetch(item.href); }}
                      onFocus={() => { if (!active) router.prefetch(item.href); }}
                      onClick={() => { if (!active) fireNavStart(); }}
                      className={`group relative flex items-center px-3 py-2 rounded-lg text-sm transition-all duration-150 ${
                        active
                          ? 'bg-white text-ink-900 shadow-soft font-medium'
                          : 'text-ink-600 hover:bg-cream-300/50 hover:text-ink-900 hover:translate-x-[1px]'
                      }`}
                    >
                      {/* 活动指示:橙色圆点条 */}
                      {active && (
                        <span
                          className="absolute left-1 top-1/2 -translate-y-1/2 w-1 h-4 rounded-full bg-claude-orange"
                          aria-hidden
                        />
                      )}
                      {/* 非活动:hover 时显示左侧细条引导 */}
                      {!active && (
                        <span
                          className="absolute left-1 top-1/2 -translate-y-1/2 w-0.5 h-3 rounded-full bg-claude-orange/0 group-hover:bg-claude-orange/50 transition-colors"
                          aria-hidden
                        />
                      )}
                      <span className="ml-[14px]">{t(item.key)}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
        <BalancePill credits={credits} changedKey={changedKey} label={tCommon('balance')} cta={tCommon('credits')} />
        <WhatsNew />
        <div className="p-4 border-t border-cream-400/60 text-xs text-ink-500 shrink-0">
          <div className="truncate">{email ?? '...'}</div>
          <button
            onClick={() => { resetStore(); setToken(null, null); router.push('/login'); }}
            className="mt-1 text-ink-400 hover:text-ink-700"
          >
            ← logout
          </button>
          <div className="mt-3 pt-3 border-t border-cream-400/40 text-[10px] uppercase tracking-eyebrow text-ink-400/80">
            作者 · <span className="font-serif normal-case tracking-tightish text-ink-500 text-[11px]">Leon</span>
          </div>
        </div>
      </aside>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pt-14 lg:pt-0">{children}</div>
      <CommandPalette />
      <RouteProgress />
    </div>
  );
}
