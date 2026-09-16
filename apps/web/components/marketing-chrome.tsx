/**
 * 营销页公共外壳 —— 顶栏 + 页脚 + Logo，与落地页同款风格。
 * 给 /pricing、/docs 等独立营销页复用，保证整站一致、专业。全部既有品牌色。
 */

import Link from 'next/link';

export function MarketingLogo({ className = '' }: { className?: string }) {
  return (
    <Link href="/" className={`inline-flex items-center gap-2 ${className}`}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
        <circle cx="12" cy="12" r="9" stroke="rgb(204,120,92)" strokeWidth="1.5" />
        <path d="M5 11.5C8 9 10 9 12 11.5C14 14 16 14 19 11.5" stroke="rgb(204,120,92)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="12" cy="12" r="1.4" fill="rgb(204,120,92)" />
      </svg>
      <span className="font-serif text-xl tracking-tightish">Neptune.AI</span>
    </Link>
  );
}

export function MarketingHeader({ active }: { active?: 'pricing' | 'docs' }) {
  const link = (href: string, label: string, key?: string) => (
    <Link
      href={href}
      className={`px-3 py-2 rounded-md transition-colors ${
        active && key === active ? 'text-ink-900 font-medium' : 'text-ink-600 hover:text-ink-900 hover:bg-cream-200/60'
      }`}
    >
      {label}
    </Link>
  );
  return (
    <nav className="sticky top-0 z-30 backdrop-blur-md bg-cream-100/80 border-b border-cream-400/60">
      <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
        <MarketingLogo />
        <div className="hidden md:flex items-center gap-1 text-sm">
          {link('/#features', '能力')}
          {link('/pricing', '定价', 'pricing')}
          {link('/docs', '文档', 'docs')}
        </div>
        <div className="flex items-center gap-1 text-sm">
          <Link href="/login" className="px-4 py-2 rounded-md text-ink-700 hover:text-ink-900 hover:bg-cream-200/60 transition-colors">
            登录
          </Link>
          <Link
            href="/register"
            className="ml-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-md font-medium text-white bg-claude-orange shadow-soft hover:bg-claude-600 hover:shadow-lift hover:-translate-y-[1px] active:translate-y-0 transition-all duration-150"
          >
            免费开始
            <span className="opacity-80">·</span>
            <span className="text-[12px] opacity-90">送 5000 积分</span>
          </Link>
        </div>
      </div>
    </nav>
  );
}

export function MarketingFooter() {
  return (
    <footer className="mt-16 border-t border-cream-400/60 bg-cream-50/50">
      <div className="max-w-6xl mx-auto px-6 py-14">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-8">
          <div className="col-span-2 md:col-span-2">
            <MarketingLogo />
            <p className="mt-4 text-sm text-ink-500 leading-relaxed max-w-xs">
              让全球生意,变得更简单。<br />
              一个对话框,替代 30+ 跨境运营工具。
            </p>
            <div className="mt-6 flex items-center gap-3 text-xs text-ink-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full" />系统正常
              </span>
              <span className="text-cream-500">·</span>
              <Link href="/status" className="hover:text-ink-700 transition-colors">状态页</Link>
            </div>
          </div>
          <FooterCol title="产品" links={[{ href: '/#features', label: '能力总览' }, { href: '/pricing', label: '定价' }, { href: '/studio', label: 'AI 作图' }, { href: '/chat', label: '对话助手' }]} />
          <FooterCol title="资源" links={[{ href: '/docs', label: '文档中心' }, { href: '/help', label: '帮助中心' }, { href: '/changelog', label: '更新日志' }, { href: '/blog', label: '博客' }]} />
          <FooterCol title="账户" links={[{ href: '/login', label: '登录' }, { href: '/register', label: '注册' }, { href: '/pricing', label: '升级' }, { href: '/status', label: '系统状态' }]} />
        </div>
        <div className="mt-12 pt-6 border-t border-cream-400/60 flex flex-col md:flex-row items-center justify-between gap-3 text-xs text-ink-400">
          <div>© 2026 Neptune.AI · 让全球生意,变得更简单</div>
          <div className="flex gap-5">
            <Link href="/legal/privacy" className="hover:text-ink-700 transition-colors">隐私</Link>
            <Link href="/legal/terms" className="hover:text-ink-700 transition-colors">条款</Link>
            <Link href="/contact" className="hover:text-ink-700 transition-colors">联系</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}

function FooterCol({ title, links }: { title: string; links: Array<{ href: string; label: string }> }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium mb-3">{title}</div>
      <ul className="space-y-2">
        {links.map((l) => (
          <li key={l.href + l.label}>
            <Link href={l.href} className="text-sm text-ink-600 hover:text-claude-orange transition-colors">{l.label}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
