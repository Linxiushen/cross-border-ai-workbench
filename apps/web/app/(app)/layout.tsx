'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  Activity, Blocks, Bot, Boxes, Brain, Cable, ChevronDown, ChevronRight, CircleDollarSign, Command,
  FilePenLine, GitBranch, Home, Image as ImageIcon, KeyRound, LayoutGrid, Library,
  LogOut, Mail, Menu, MessageSquare, Palette, PanelLeftClose, PanelLeftOpen, Plug, Search,
  Send, Settings, ShieldCheck, ShoppingBag, Sparkles, Store, WalletCards, Workflow, Radio,
  Wrench, X, Zap, type LucideIcon,
} from 'lucide-react';
import { api, getToken, setToken } from '@/lib/api';
import { useBalanceStore } from '@/lib/balance-store';
import { ThemeToggle } from '@/components/theme-toggle';
import { useThemeBranding } from '@/components/theme-provider';
import { CommandPalette } from '@/components/command-palette';
import { RouteProgress, fireNavStart } from '@/components/route-progress';
import { WhatsNew } from '@/components/whats-new';
import { openCommandPalette } from '@/hooks/use-command-palette';
import { startShellBootstrap } from '@/lib/shell-bootstrap';

// Notifications are secondary chrome; load their stream/list UI after the shell
// is interactive. The viewport gate below still mounts exactly one instance.
const NotificationBell = dynamic(() => import('@/components/notification-bell').then((module) => module.NotificationBell), {
  ssr: false,
  loading: () => <span className="inline-block h-10 w-10 shrink-0" aria-hidden="true" />,
});

type NavItem = { href: string; key: string; label?: string; icon: LucideIcon; adminOnly?: boolean };

const CORE_NAV: readonly NavItem[] = [
  { href: '/workstation', key: 'dashboard', label: '工作站', icon: LayoutGrid },
  { href: '/chat', key: 'chat', icon: MessageSquare },
  { href: '/agents', key: 'agentTeam', label: 'Agent 与技能', icon: Bot },
  { href: '/studio', key: 'studio', label: 'GenScape 画布', icon: ImageIcon },
  { href: '/connections', key: 'integrations', label: '模型与连接', icon: Cable },
  { href: '/information', key: 'information', label: '资讯与播报', icon: Radio },
];

const BUILD_NAV: readonly NavItem[] = [
  { href: '/workflows', key: 'workflows', icon: GitBranch },
  { href: '/workflow-engine', key: 'workflowEngine', icon: Workflow },
  { href: '/skills', key: 'skills', icon: Blocks },
  { href: '/knowledge-graph', key: 'knowledge', label: '知识画布', icon: Brain },
  { href: '/extensions', key: 'marketplace', label: '扩展与组件', icon: Boxes },
];

const OPERATE_NAV: readonly NavItem[] = [
  { href: '/dashboard', key: 'dashboard', label: '业务仪表盘', icon: Home },
  { href: '/opportunity-finder', key: 'opportunityFinder', icon: ShoppingBag },
  { href: '/listing-studio', key: 'listingStudio', icon: FilePenLine },
  { href: '/amazon', key: 'amazon', icon: Store },
  { href: '/publish', key: 'publish', icon: Send },
  { href: '/knowledge', key: 'knowledge', icon: Library },
];

const MORE_NAV: readonly NavItem[] = [
  { href: '/keyword-intel', key: 'keywordIntel', icon: Search },
  { href: '/review-mining', key: 'reviewMining', icon: Sparkles },
  { href: '/ppc-autopilot', key: 'ppcAutopilot', icon: Zap },
  { href: '/profit-pulse', key: 'profitPulse', icon: Activity },
  { href: '/category-research', key: 'categoryResearch', icon: LayoutGrid },
  { href: '/email', key: 'email', icon: Mail },
  { href: '/tool-catalog', key: 'toolCatalog', icon: Wrench },
  { href: '/tool-catalog/custom', key: 'customMcp', icon: Boxes },
  { href: '/prompt-lab', key: 'promptLab', icon: Bot },
  { href: '/marketplace', key: 'marketplace', icon: ShoppingBag },
  { href: '/benchmark/arena', key: 'benchmarkArena', icon: Activity },
  { href: '/traces', key: 'traces', icon: Activity },
];

const SETTINGS_NAV: readonly NavItem[] = [
  { href: '/settings/appearance', key: 'appearance', label: '外观与主题', icon: Palette },
  { href: '/settings/integrations', key: 'integrations', icon: Plug },
  { href: '/settings/byok', key: 'byok', icon: KeyRound },
  { href: '/settings/memory', key: 'memory', icon: Brain },
  { href: '/settings/analytics', key: 'analytics', icon: Activity },
  { href: '/settings/budget', key: 'budget', icon: WalletCards },
  { href: '/settings/billing', key: 'billing', icon: CircleDollarSign },
  { href: '/settings/quota', key: 'quota', icon: LayoutGrid },
  { href: '/settings/mcp-server', key: 'mcpServer', icon: Wrench },
  { href: '/settings/mcp-client', key: 'mcpClient', icon: Plug },
  { href: '/settings/approvals', key: 'approvals', icon: ShieldCheck },
  { href: '/settings/privacy', key: 'privacy', icon: ShieldCheck },
  { href: '/settings/branding', key: 'branding', icon: Sparkles },
  { href: '/settings/api-tokens', key: 'apiTokens', icon: KeyRound },
  { href: '/settings/webhooks', key: 'webhooks', icon: Workflow },
  { href: '/settings/ssh', key: 'sshHosts', icon: KeyRound },
  { href: '/settings/a2a', key: 'a2a', icon: Bot },
  { href: '/settings/chat-integrations', key: 'chatIntegrations', icon: MessageSquare },
  { href: '/settings/subscription', key: 'subscription', icon: WalletCards },
  { href: '/settings/sso', key: 'sso', icon: ShieldCheck, adminOnly: true },
  { href: '/settings/audit', key: 'audit', icon: Activity, adminOnly: true },
  { href: '/settings/compliance', key: 'compliance', icon: ShieldCheck, adminOnly: true },
  { href: '/settings/admin', key: 'admin', icon: Settings, adminOnly: true },
  { href: '/eval', key: 'evalNav', icon: Activity },
  { href: '/api-docs', key: 'apiDocs', icon: Library },
];

const ADMIN_NAV: readonly NavItem[] = [
  { href: '/admin/observability', key: 'adminObservability', icon: Activity, adminOnly: true },
  { href: '/admin/slo', key: 'adminSlo', icon: Activity, adminOnly: true },
  { href: '/admin/queues', key: 'adminQueues', icon: Boxes, adminOnly: true },
  { href: '/admin/quotas', key: 'adminQuotas', icon: LayoutGrid, adminOnly: true },
  { href: '/admin/audit', key: 'adminAudit', icon: ShieldCheck, adminOnly: true },
  { href: '/admin/approvals', key: 'adminApprovals', icon: ShieldCheck, adminOnly: true },
];

function isRouteActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Brand({ compact = false }: { compact?: boolean }) {
  const branding = useThemeBranding();
  return (
    <Link href="/workstation" className="flex min-w-0 items-center gap-3 rounded-md" title={branding.brand}>
      <span className="workbench-logo flex h-10 w-10 shrink-0 items-center justify-center bg-ink-900 text-white">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={branding.logoUrl} alt="" className="h-5 w-5 object-contain" />
        ) : (
          <Bot size={20} strokeWidth={1.8} aria-hidden="true" />
        )}
      </span>
      {!compact && (
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-ink-900">{branding.brand}</span>
          <span className="mt-0.5 block text-[10px] font-medium text-ink-500">Personal workspace</span>
        </span>
      )}
    </Link>
  );
}

function NavLink({ item, pathname, compact, label }: { item: NavItem; pathname: string; compact: boolean; label: string }) {
  const active = isRouteActive(pathname, item.href);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      prefetch={false}
      aria-current={active ? 'page' : undefined}
      title={compact ? label : undefined}
      onClick={() => { if (!active) fireNavStart(); }}
      className={`workbench-nav-item group relative flex h-10 items-center text-[13px] font-medium transition-colors ${compact ? 'justify-center px-2' : 'gap-3 px-3'} ${
        active
          ? 'bg-white text-ink-900'
          : 'text-ink-700 hover:bg-white/45 hover:text-ink-900'
      }`}
    >
      <Icon size={18} strokeWidth={active ? 1.9 : 1.65} className={active ? 'text-ink-900' : 'text-ink-700 group-hover:text-ink-900'} aria-hidden="true" />
      {!compact && <span className="min-w-0 truncate">{label}</span>}
    </Link>
  );
}

function NavSection({ title, items, pathname, compact, isAdmin, translate }: {
  title: string; items: readonly NavItem[]; pathname: string; compact: boolean; isAdmin: boolean; translate: (key: string) => string;
}) {
  const visible = items.filter((item) => !item.adminOnly || isAdmin);
  if (visible.length === 0) return null;
  return (
    <section className="mt-6 first:mt-2">
      {compact ? <div className="mx-2 mb-3 border-t border-ink-300/25" aria-hidden="true" /> : <div className="mb-2 px-3 text-[11px] font-normal text-ink-500">{title}</div>}
      <div className="space-y-1">
        {visible.map((item) => <NavLink key={item.href} item={item} pathname={pathname} compact={compact} label={item.label ?? translate(item.key)} />)}
      </div>
    </section>
  );
}

function BalanceRow({ credits, compact }: { credits: number | null; compact: boolean }) {
  const low = credits !== null && credits < 200;
  return (
    <Link
      href="/settings/billing"
      className={`flex min-h-10 items-center rounded-full bg-white/80 text-ink-600 shadow-soft hover:bg-white hover:text-ink-900 ${compact ? 'justify-center px-2' : 'gap-2.5 px-3'}`}
      title={compact ? `余额 ${credits?.toLocaleString() ?? '--'}` : undefined}
    >
      <CircleDollarSign size={16} className={low ? 'text-amber-700' : 'text-ink-700'} aria-hidden="true" />
      {!compact && (
        <>
          <span className="text-xs text-ink-500">积分余额</span>
          <span className={`ml-auto text-xs font-semibold tabular-nums ${low ? 'text-amber-700' : 'text-ink-800'}`}>{credits === null ? '--' : credits.toLocaleString()}</span>
        </>
      )}
    </Link>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const t = useTranslations('nav');
  const credits = useBalanceStore((state) => state.credits);
  const setStoreCredits = useBalanceStore((state) => state.setCredits);
  const resetStore = useBalanceStore((state) => state.reset);
  const [email, setEmail] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [isDesktop, setIsDesktop] = useState<boolean | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [identityLoadError, setIdentityLoadError] = useState(false);
  const [balanceLoadError, setBalanceLoadError] = useState(false);
  const [shellLoadRevision, setShellLoadRevision] = useState(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const mobileNavRef = useRef<HTMLElement>(null);
  const navScrollRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setMobileOpen(false);
    if (MORE_NAV.some((item) => isRouteActive(pathname, item.href))) setMoreOpen(true);
    if (pathname.startsWith('/settings') || pathname.startsWith('/admin') || pathname === '/eval' || pathname === '/api-docs') setSettingsOpen(true);
  }, [pathname]);

  useEffect(() => {
    try { setDesktopCollapsed(window.localStorage.getItem('neptune.shell.collapsed') === '1'); } catch {}
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const syncViewport = () => {
      setIsDesktop(media.matches);
      if (media.matches) setMobileOpen(false);
    };
    syncViewport();
    media.addEventListener('change', syncViewport);
    return () => media.removeEventListener('change', syncViewport);
  }, []);

  useEffect(() => {
    if (!mobileOpen || isDesktop) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    let secondFocusFrame = 0;
    const firstFocusFrame = window.requestAnimationFrame(() => {
      secondFocusFrame = window.requestAnimationFrame(() => {
        closeButtonRef.current?.focus({ preventScroll: true });
      });
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        mobileNavRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(firstFocusFrame);
      if (secondFocusFrame) window.cancelAnimationFrame(secondFocusFrame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      if (menuButtonRef.current?.getClientRects().length) {
        menuButtonRef.current.focus();
      } else {
        mobileNavRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
      }
    };
  }, [mobileOpen, isDesktop]);

  useEffect(() => {
    if (!getToken()) { router.push('/login'); return; }
    setIdentityLoadError(false);
    setBalanceLoadError(false);
    return startShellBootstrap({
      loadIdentity: api.me,
      loadBalance: api.balance,
      hasCredentials: () => Boolean(getToken()),
      onIdentity: (me) => {
        setEmail(me.email);
        setIsAdmin(Boolean(me.isAdmin));
      },
      onBalance: (balance) => setStoreCredits(balance.credits),
      onIdentityError: () => setIdentityLoadError(true),
      onBalanceError: () => setBalanceLoadError(true),
      onSignedOut: () => router.push('/login'),
    });
  }, [router, setStoreCredits, shellLoadRevision]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const nav = navScrollRef.current;
      const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!nav || !active) return;
      const navRect = nav.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      if (activeRect.top < navRect.top + 8) nav.scrollTop -= navRect.top + 8 - activeRect.top;
      else if (activeRect.bottom > navRect.bottom - 8) nav.scrollTop += activeRect.bottom - navRect.bottom + 8;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isAdmin, moreOpen, pathname, settingsOpen]);

  const toggleDesktop = () => {
    setDesktopCollapsed((current) => {
      const next = !current;
      try { window.localStorage.setItem('neptune.shell.collapsed', next ? '1' : '0'); } catch {}
      return next;
    });
  };
  const compact = isDesktop === true && desktopCollapsed;
  const shellLoadError = identityLoadError ? '账户信息读取失败' : balanceLoadError ? '余额读取失败' : null;
  const currentNav = [...CORE_NAV, ...BUILD_NAV, ...OPERATE_NAV, ...MORE_NAV, ...SETTINGS_NAV, ...ADMIN_NAV]
    .sort((a, b) => b.href.length - a.href.length)
    .find((item) => isRouteActive(pathname, item.href));
  const CurrentIcon = currentNav?.icon ?? LayoutGrid;
  const currentLabel = currentNav ? currentNav.label ?? t(currentNav.key) : '工作空间';

  return (
    <div className="workbench-frame">
    <div className="workbench-shell">
      <header className="fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-between bg-[var(--shell)] px-3 lg:hidden">
        <button ref={menuButtonRef} type="button" onClick={() => setMobileOpen(true)} aria-label="打开导航" aria-expanded={mobileOpen} className="inline-flex h-10 w-10 items-center justify-center rounded-md text-ink-600 hover:bg-cream-200">
          <Menu size={20} aria-hidden="true" />
        </button>
        <Brand />
        <div className="flex shrink-0 items-center"><ThemeToggle compact />{isDesktop === false && <NotificationBell />}</div>
      </header>

      {mobileOpen && <button type="button" tabIndex={-1} aria-label="关闭导航" className="fixed inset-0 z-40 cursor-default bg-scrim/40 backdrop-blur-[1px] lg:hidden" onClick={() => setMobileOpen(false)} />}

      <aside
        ref={mobileNavRef}
        aria-label="主导航"
        className={`workbench-sidebar fixed inset-y-0 left-0 z-50 grid w-[268px] min-h-0 shrink-0 grid-rows-[76px_auto_minmax(0,1fr)_auto] overflow-hidden transition-[width,transform,visibility] duration-200 lg:static lg:visible lg:pointer-events-auto ${compact ? 'lg:w-[80px]' : 'lg:w-[244px]'} ${mobileOpen ? 'translate-x-0 visible pointer-events-auto shadow-card' : '-translate-x-full invisible pointer-events-none lg:translate-x-0 lg:shadow-none'}`}
      >
        <div className={`flex h-[76px] shrink-0 items-center ${compact ? 'lg:justify-center lg:px-2' : 'justify-between px-5'}`}>
          <Brand compact={compact} />
          <div className="flex items-center gap-1">
            {!compact && <button type="button" onClick={toggleDesktop} aria-label="收起侧栏" className="hidden h-8 w-8 items-center justify-center rounded-full text-ink-600 hover:bg-white/60 lg:inline-flex"><PanelLeftClose size={17} aria-hidden /></button>}
            <button ref={closeButtonRef} type="button" onClick={() => setMobileOpen(false)} aria-label="关闭导航" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-500 hover:bg-cream-200 hover:text-ink-900 lg:hidden">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="shrink-0 px-4 pt-1">
          <button type="button" onClick={openCommandPalette} title={compact ? '搜索或运行命令' : undefined} className={`material-inset flex h-10 w-full items-center rounded-full text-ink-500 hover:bg-white/70 hover:text-ink-800 ${compact ? 'justify-center' : 'gap-2 px-3'}`}>
            <Search size={16} aria-hidden="true" />
            {!compact && (
              <>
                <span className="text-xs">搜索工作空间</span>
                <kbd className="ml-auto inline-flex items-center gap-0.5 rounded bg-white/70 px-1.5 py-0.5 text-[10px] text-ink-500"><Command size={10} aria-hidden="true" />K</kbd>
              </>
            )}
          </button>
        </div>

        <nav ref={navScrollRef} className="min-h-0 overscroll-contain overflow-y-auto px-4 pb-4 pt-2">
          <NavSection title="工作台" items={CORE_NAV} pathname={pathname} compact={compact} isAdmin={isAdmin} translate={(key) => t(key)} />
          <NavSection title="构建" items={BUILD_NAV} pathname={pathname} compact={compact} isAdmin={isAdmin} translate={(key) => t(key)} />
          <NavSection title="运营" items={OPERATE_NAV} pathname={pathname} compact={compact} isAdmin={isAdmin} translate={(key) => t(key)} />

          <section className="mt-4">
            <button type="button" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen} title={compact ? '更多工具' : undefined} className={`flex h-10 w-full items-center rounded-full text-[13px] font-medium text-ink-700 hover:bg-white/45 hover:text-ink-900 ${compact ? 'justify-center px-2' : 'gap-3 px-3'}`}>
              <LayoutGrid size={18} className="text-ink-700" aria-hidden="true" />
              {!compact && <><span>更多工具</span><ChevronDown size={15} className={`ml-auto transition-transform ${moreOpen ? 'rotate-180' : ''}`} aria-hidden="true" /></>}
            </button>
            {moreOpen && <div className={compact ? 'mt-1' : 'mt-1 ml-2 border-l border-cream-400 pl-2'}>{MORE_NAV.map((item) => <NavLink key={item.href} item={item} pathname={pathname} compact={compact} label={t(item.key)} />)}</div>}
          </section>

          <section className="mt-2">
            <button type="button" onClick={() => setSettingsOpen((open) => !open)} aria-expanded={settingsOpen} title={compact ? '设置' : undefined} className={`flex h-10 w-full items-center rounded-full text-[13px] font-medium ${pathname.startsWith('/settings') || pathname.startsWith('/admin') ? 'bg-white text-ink-900 shadow-soft' : 'text-ink-700 hover:bg-white/45 hover:text-ink-900'} ${compact ? 'justify-center px-2' : 'gap-3 px-3'}`}>
              <Settings size={18} className="text-ink-700" aria-hidden="true" />
              {!compact && <><span>设置</span><ChevronDown size={15} className={`ml-auto transition-transform ${settingsOpen ? 'rotate-180' : ''}`} aria-hidden="true" /></>}
            </button>
            {settingsOpen && (
              <div className={compact ? 'mt-1' : 'mt-1 ml-2 border-l border-cream-400 pl-2'}>
                {SETTINGS_NAV.filter((item) => !item.adminOnly || isAdmin).map((item) => <NavLink key={item.href} item={item} pathname={pathname} compact={compact} label={item.label ?? t(item.key)} />)}
                {isAdmin && ADMIN_NAV.map((item) => <NavLink key={item.href} item={item} pathname={pathname} compact={compact} label={t(item.key)} />)}
              </div>
            )}
          </section>
        </nav>

        <div className="relative z-10 shrink-0 border-t border-white/40 bg-[var(--shell)] p-4">
          <BalanceRow credits={credits} compact={compact} />
          {!compact && <WhatsNew />}
          {shellLoadError && (
            <button
              type="button"
              onClick={() => setShellLoadRevision((revision) => revision + 1)}
              className={`mt-2 flex min-h-8 w-full items-center rounded-md text-[11px] text-amber-700 hover:bg-white/60 ${compact ? 'justify-center' : 'gap-2 px-2 text-left'}`}
              aria-label={`${shellLoadError}，重试`}
              title={compact ? `${shellLoadError}，重试` : undefined}
            >
              <Activity size={13} aria-hidden="true" />
              {!compact && <span>{shellLoadError} · 重试</span>}
            </button>
          )}
          <div className={`mt-2 flex items-center rounded-md ${compact ? 'justify-center' : 'gap-2.5 px-1 py-1'}`}>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[11px] font-semibold text-white">{(email?.[0] ?? 'N').toUpperCase()}</div>
            {!compact && <div className="min-w-0 flex-1"><div className="truncate text-xs font-medium text-ink-800">{email ?? '正在连接...'}</div><div className="text-[10px] text-ink-400">工作空间成员</div></div>}
            {!compact && (
              <button type="button" onClick={() => { resetStore(); setToken(null, null); router.push('/login'); }} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-400 hover:bg-cream-200 hover:text-ink-800" title="退出登录" aria-label="退出登录"><LogOut size={15} aria-hidden="true" /></button>
            )}
          </div>
          <button type="button" onClick={toggleDesktop} className={`mt-1 hidden h-8 w-full items-center rounded-md text-xs text-ink-400 hover:bg-cream-200 hover:text-ink-700 lg:flex ${compact ? 'justify-center' : 'gap-2 px-2'}`} title={compact ? '展开侧栏' : '收起侧栏'}>
            {compact ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}{!compact && <span>收起侧栏</span>}
          </button>
        </div>
      </aside>

      <div className="workbench-main">
        <div className="workbench-topbar flex shrink-0 items-center justify-between gap-3 px-5 sm:px-7">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <Link href="/workstation" className="hidden shrink-0 text-ink-500 hover:text-ink-900 sm:inline">工作空间</Link>
            <ChevronRight size={13} className="hidden shrink-0 text-ink-300 sm:block" aria-hidden />
            <CurrentIcon size={16} className="shrink-0 text-ink-700" aria-hidden />
            <span className="truncate font-medium text-ink-800">{currentLabel}</span>
          </div>
          <div className="hidden shrink-0 items-center gap-2 lg:flex"><ThemeToggle /><span className="rounded-full bg-cream-100 px-3 py-1.5 text-[10px] text-ink-500">个人工作空间</span>{isDesktop === true && <NotificationBell />}</div>
        </div>
        <div className="app-content">{children}</div>
      </div>
      <CommandPalette />
      <RouteProgress />
    </div>
    </div>
  );
}
