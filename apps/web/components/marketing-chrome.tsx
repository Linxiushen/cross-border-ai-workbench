import Link from 'next/link';
import { ArrowUpRight, Bot } from 'lucide-react';

export function MarketingLogo({ className = '' }: { className?: string }) {
  return (
    <Link href="/" className={`inline-flex items-center gap-2.5 rounded-xl ${className}`}>
      <span className="flex h-9 w-9 items-center justify-center rounded-[13px] bg-ink-900 text-white shadow-soft"><Bot size={20} strokeWidth={1.7} aria-hidden="true" /></span>
      <span className="text-lg font-semibold tracking-tight text-ink-900">Neptune.AI</span>
    </Link>
  );
}

export function MarketingHeader({ active }: { active?: 'pricing' | 'docs' }) {
  const link = (href: string, label: string, key?: string) => (
    <Link href={href} className={`rounded-full px-4 py-2.5 transition-colors ${active && key === active ? 'bg-white font-medium text-ink-900 shadow-soft' : 'text-ink-600 hover:bg-white/70 hover:text-ink-900'}`}>{label}</Link>
  );
  return (
    <header className="sticky top-0 z-30 px-3 pt-3 sm:px-6 sm:pt-4">
      <nav aria-label="主导航" className="mx-auto flex h-[72px] max-w-6xl items-center justify-between gap-3 rounded-[24px] border border-white/70 bg-cream-100/90 px-4 shadow-soft backdrop-blur-xl sm:px-6">
        <MarketingLogo />
        <div className="hidden items-center gap-1 text-sm md:flex">{link('/#features', '能力')}{link('/pricing', '定价', 'pricing')}{link('/docs', '文档', 'docs')}</div>
        <div className="flex shrink-0 items-center gap-1 text-sm">
          <Link href="/login" className="hidden rounded-full px-3 py-2.5 text-ink-700 transition-colors hover:bg-white hover:text-ink-900 sm:block sm:px-4">登录</Link>
          <Link href="/register" className="inline-flex min-h-10 items-center gap-2 rounded-full bg-ink-900 px-4 text-[13px] font-medium text-white shadow-soft transition-colors hover:bg-ink-800 sm:px-5">免费开始<ArrowUpRight size={14} aria-hidden="true" /></Link>
        </div>
      </nav>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="px-3 pb-3 pt-10 sm:px-6 sm:pb-6">
      <div className="material-card mx-auto max-w-6xl rounded-[28px] bg-white px-6 py-10 sm:px-10 sm:py-12">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-5">
          <div className="col-span-2"><MarketingLogo /><p className="mt-4 max-w-xs text-sm leading-6 text-ink-500">让全球生意，变得更简单。<br />你的模型、智能体与创作，聚在一个空间。</p><Link href="/status" className="mt-6 inline-flex items-center gap-1.5 text-xs text-ink-500 transition-colors hover:text-ink-900">查看系统状态<ArrowUpRight size={13} aria-hidden="true" /></Link></div>
          <FooterCol title="产品" links={[{ href: '/#features', label: '能力总览' }, { href: '/pricing', label: '定价' }, { href: '/studio', label: 'AI 作图' }, { href: '/workstation', label: 'AI 工作站' }]} />
          <FooterCol title="资源" links={[{ href: '/docs', label: '文档中心' }, { href: '/help', label: '帮助中心' }, { href: '/changelog', label: '更新日志' }, { href: '/blog', label: '博客' }]} />
          <FooterCol title="账户" links={[{ href: '/login', label: '登录' }, { href: '/register', label: '注册' }, { href: '/pricing', label: '升级' }, { href: 'https://github.com/Linxiushen/cross-border-ai-workbench/issues', label: '项目反馈' }]} />
        </div>
        <div className="mt-10 flex flex-col items-start justify-between gap-4 border-t border-cream-300 pt-6 text-xs text-ink-400 sm:flex-row sm:items-center"><div>© 2026 Neptune.AI</div><div className="flex gap-5"><Link href="/settings/privacy" className="hover:text-ink-700">隐私设置</Link><Link href="https://github.com/Linxiushen/cross-border-ai-workbench/blob/main/LICENSE" className="hover:text-ink-700">开源许可</Link><Link href="/en" className="hover:text-ink-700">English</Link></div></div>
      </div>
    </footer>
  );
}

export function ResourceHeader({ active }: { active: 'help' | 'status' | 'changelog' | 'blog' }) {
  const items = [{ key: 'help', href: '/help', label: '帮助中心' }, { key: 'status', href: '/status', label: '系统状态' }, { key: 'changelog', href: '/changelog', label: '更新日志' }, { key: 'blog', href: '/blog', label: '博客' }];
  return <><MarketingHeader /><nav aria-label="资源导航" className="mx-auto mt-6 flex max-w-5xl items-center gap-1 overflow-x-auto px-5 pb-1 sm:px-6">{items.map((item) => <Link key={item.key} href={item.href} aria-current={active === item.key ? 'page' : undefined} className={`shrink-0 rounded-full px-4 py-2.5 text-xs transition-colors ${active === item.key ? 'bg-white font-medium text-ink-900 shadow-soft' : 'text-ink-500 hover:bg-white/60 hover:text-ink-900'}`}>{item.label}</Link>)}</nav></>;
}

function FooterCol({ title, links }: { title: string; links: Array<{ href: string; label: string }> }) {
  return <div><div className="mb-4 text-[11px] font-medium text-ink-400">{title}</div><ul className="space-y-3">{links.map((l) => <li key={l.href + l.label}><Link href={l.href} className="text-sm text-ink-600 transition-colors hover:text-ink-900">{l.label}</Link></li>)}</ul></div>;
}
