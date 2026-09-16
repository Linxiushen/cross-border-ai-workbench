import Link from 'next/link';
import type { Metadata } from 'next';
import { TestimonialsCarousel } from '@/components/testimonials-carousel';
import { FeaturesGrid } from '@/components/features-grid';
import { HeroProductMockup } from '@/components/hero-product-mockup';
import { HowItWorks } from '@/components/how-it-works';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

export const metadata: Metadata = {
  alternates: {
    canonical: SITE_URL,
    languages: { 'zh-CN': SITE_URL, 'en-US': `${SITE_URL}/en` },
  },
};

function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
        <circle cx="12" cy="12" r="9" stroke="rgb(204,120,92)" strokeWidth="1.5" />
        <path
          d="M5 11.5C8 9 10 9 12 11.5C14 14 16 14 19 11.5"
          stroke="rgb(204,120,92)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="1.4" fill="rgb(204,120,92)" />
      </svg>
      <span className="font-serif text-xl tracking-tightish">Neptune.AI</span>
    </span>
  );
}

export default function HomePage() {
  return (
    <main className="min-h-screen">
      {/* ─── 顶栏:sticky + 毛玻璃 + hairline 边线 ─── */}
      <nav className="sticky top-0 z-30 backdrop-blur-md bg-cream-100/80 border-b border-cream-400/60">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Logo />
          <div className="hidden md:flex items-center gap-1 text-sm text-ink-600">
            <a href="#features" className="px-3 py-2 rounded-md hover:text-ink-900 hover:bg-cream-200/60 transition-colors">能力</a>
            <Link href="/pricing" className="px-3 py-2 rounded-md hover:text-ink-900 hover:bg-cream-200/60 transition-colors">定价</Link>
            <Link href="/docs" className="px-3 py-2 rounded-md hover:text-ink-900 hover:bg-cream-200/60 transition-colors">文档</Link>
          </div>
          <div className="flex items-center gap-1 text-sm">
            <Link
              href="/login"
              className="px-4 py-2 rounded-md text-ink-700 hover:text-ink-900 hover:bg-cream-200/60 transition-colors"
            >
              登录
            </Link>
            <Link
              href="/register"
              className="ml-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-md font-medium text-white
                         bg-claude-orange shadow-soft hover:bg-claude-600 hover:shadow-lift hover:-translate-y-[1px]
                         active:translate-y-0 transition-all duration-150"
            >
              免费开始
              <span className="opacity-80">·</span>
              <span className="text-[12px] opacity-90">送 5000 积分</span>
            </Link>
          </div>
        </div>
      </nav>

      {/* ─── Hero ─── */}
      <section className="relative isolate overflow-hidden">
        {/* 柔和径向纵深(只用既有品牌色,不引入新配色) */}
        <div
          aria-hidden
          className="absolute inset-0 -z-10"
          style={{ background: 'radial-gradient(62% 48% at 50% 0%, rgba(204,120,92,0.07), transparent 70%)' }}
        />
        {/* 两侧细横纹装饰(印刷栏外的 margin marks) */}
        <div aria-hidden className="hidden md:block absolute left-6 top-28 w-10 h-px bg-claude-orange/40" />
        <div aria-hidden className="hidden md:block absolute right-6 top-28 w-10 h-px bg-claude-orange/40" />

        <div className="relative max-w-5xl mx-auto px-6 pt-20 md:pt-24 pb-16 text-center">
          {/* eyebrow chip */}
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 mb-8 text-xs text-ink-600 bg-white/80 backdrop-blur border border-cream-400/80 rounded-full shadow-soft">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full rounded-full bg-claude-500 opacity-60 animate-ping"></span>
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-claude-500"></span>
            </span>
            为跨境卖家而生 · 私有数据 · 商用模型
          </div>

          <h1 className="font-serif text-5xl md:text-6xl lg:text-7xl leading-[1.05] tracking-tightish text-ink-900 animate-fade-up">
            让全球生意，
            <br />
            <span className="relative inline-block">
              <span className="relative z-10 text-claude-600">变得更简单。</span>
              {/* 标题强调下划线:橙色斜线挑标,印刷质感 */}
              <span
                aria-hidden
                className="absolute left-0 right-0 bottom-2 h-2 bg-claude-200/60 -z-0 rounded-sm"
              />
            </span>
          </h1>

          <p className="mt-8 text-lg text-ink-600 max-w-2xl mx-auto leading-relaxed animate-fade-up [animation-delay:120ms]">
            Neptune.AI 用一个对话框,替代 30+ 跨境运营工具。
            <br className="hidden md:block" />
            AI 替你选品、出图、写文案、投广告、做报表。
          </p>

          <div className="mt-12 flex flex-col sm:flex-row gap-3 justify-center animate-fade-up [animation-delay:240ms]">
            <Link
              href="/register"
              className="group inline-flex items-center justify-center gap-2 px-7 py-3 rounded-lg font-medium
                         bg-ink-900 text-cream-50 shadow-lift hover:bg-ink-800 hover:-translate-y-[1px]
                         active:translate-y-0 transition-all duration-150"
            >
              立即免费试用
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="transition-transform duration-200 group-hover:translate-x-0.5"
              >
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            </Link>
            <Link
              href="/studio"
              className="inline-flex items-center justify-center gap-2 px-7 py-3 rounded-lg font-medium
                         bg-white border border-cream-400 text-ink-700 hover:border-ink-400 hover:bg-cream-50 hover:shadow-soft
                         transition-all duration-150"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              查看在线 Demo
            </Link>
          </div>

          <p className="mt-7 text-xs text-ink-400 animate-fade-up [animation-delay:360ms]">
            不需要信用卡 · 30 秒注册 · 5000 积分免费用
          </p>

          {/* 产品预览:首屏就"看到产品",而不是只读悬空文案 */}
          <div className="mt-14 md:mt-16 animate-fade-up [animation-delay:480ms]">
            <HeroProductMockup />
          </div>
        </div>
      </section>

      {/* ─── 数据条:以能力为锚的可信指标 ─── */}
      <section className="border-y border-cream-400/60 bg-cream-50/40">
        <div className="max-w-5xl mx-auto px-6 py-9 grid grid-cols-2 md:grid-cols-4 gap-y-6 gap-x-4 text-center">
          <Stat value="30+" label="替代的运营工具" />
          <Stat value="77" label="内置 AI 工具与技能" />
          <Stat value="5" label="大平台覆盖" />
          <Stat value="5,000" label="注册即送积分" />
        </div>
      </section>

      {/* ─── 平台行 ─── */}
      <section className="py-12">
        <div className="max-w-5xl mx-auto px-6 text-center">
          <div className="text-[11px] uppercase tracking-eyebrow text-ink-400 mb-5">为这些平台的卖家而生</div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {['Amazon', 'TikTok Shop', 'Temu', 'Walmart', 'Shopify', 'eBay'].map((p) => (
              <span
                key={p}
                className="px-3.5 py-1.5 rounded-full bg-white border border-cream-400 text-sm text-ink-500 font-serif"
              >
                {p}
              </span>
            ))}
          </div>
        </div>
      </section>

      <HowItWorks />

      <div id="features">
        <FeaturesGrid />
      </div>

      <TestimonialsCarousel />

      {/* ─── Footer:多列编辑式 ─── */}
      <footer className="mt-12 border-t border-cream-400/60 bg-cream-50/50">
        <div className="max-w-6xl mx-auto px-6 py-16">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-8">
            <div className="col-span-2 md:col-span-2">
              <Logo />
              <p className="mt-4 text-sm text-ink-500 leading-relaxed max-w-xs">
                让全球生意,变得更简单。<br />
                一个对话框,替代 30+ 跨境运营工具。
              </p>
              <div className="mt-6 flex items-center gap-3 text-xs text-ink-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full" />
                  系统正常
                </span>
                <span className="text-cream-500">·</span>
                <Link href="/status" className="hover:text-ink-700 transition-colors">
                  状态页
                </Link>
              </div>
            </div>
            <FooterCol
              title="产品"
              links={[
                { href: '/studio', label: 'AI 作图' },
                { href: '/chat', label: '对话助手' },
                { href: '/workflow-engine', label: '工作流' },
                { href: '/knowledge', label: '知识库' },
              ]}
            />
            <FooterCol
              title="资源"
              links={[
                { href: '/blog', label: '博客' },
                { href: '/docs', label: '文档' },
                { href: '/changelog', label: '更新日志' },
                { href: '/pricing', label: '定价' },
              ]}
            />
            <FooterCol
              title="账户"
              links={[
                { href: '/login', label: '登录' },
                { href: '/register', label: '注册' },
                { href: '/settings/billing', label: '充值' },
                { href: '/settings/subscription', label: '订阅' },
              ]}
            />
          </div>
          <div className="mt-12 pt-6 border-t border-cream-400/60 flex flex-col md:flex-row items-center justify-between gap-3 text-xs text-ink-400">
            <div>© 2026 Neptune.AI · 让全球生意,变得更简单</div>
            <div className="flex gap-5">
              <Link href="/legal/privacy" className="hover:text-ink-700 transition-colors">
                隐私
              </Link>
              <Link href="/legal/terms" className="hover:text-ink-700 transition-colors">
                条款
              </Link>
              <Link href="/contact" className="hover:text-ink-700 transition-colors">
                联系
              </Link>
            </div>
          </div>
        </div>
      </footer>
    </main>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="font-serif text-3xl md:text-4xl text-ink-900 tracking-tightish">
        {value}
        <span className="text-claude-orange">.</span>
      </div>
      <div className="mt-1 text-xs text-ink-500">{label}</div>
    </div>
  );
}

function FooterCol({ title, links }: { title: string; links: Array<{ href: string; label: string }> }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium mb-3">
        {title}
      </div>
      <ul className="space-y-2">
        {links.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="text-sm text-ink-600 hover:text-claude-orange transition-colors">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
