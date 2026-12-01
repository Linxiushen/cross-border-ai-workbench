import Link from 'next/link';
import type { Metadata } from 'next';
import { ArrowRight, Check, Globe2, Layers3, Network, ShieldCheck, Sparkles, Workflow, Zap } from 'lucide-react';
import { TestimonialsCarousel } from '@/components/testimonials-carousel';
import { FeaturesGrid } from '@/components/features-grid';
import { HeroProductMockup } from '@/components/hero-product-mockup';
import { HowItWorks } from '@/components/how-it-works';
import { MarketingFooter, MarketingHeader } from '@/components/marketing-chrome';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

export const metadata: Metadata = {
  alternates: { canonical: SITE_URL, languages: { 'zh-CN': SITE_URL, 'en-US': `${SITE_URL}/en` } },
};

export default function HomePage() {
  return (
    <main className="landing-page min-h-screen overflow-hidden bg-cream-200">
      <MarketingHeader />
      <section className="mx-auto max-w-6xl px-3 pt-4 sm:px-0 sm:pt-6">
        <div className="landing-hero material-card relative overflow-hidden rounded-[32px] bg-white px-5 pb-5 pt-10 sm:px-9 sm:pt-12 lg:px-12 lg:pt-14">
          <div className="landing-hero-grid" aria-hidden="true" />
          <div className="landing-hero-orb landing-hero-orb-a" aria-hidden="true" />
          <div className="landing-hero-orb landing-hero-orb-b" aria-hidden="true" />
          <div className="relative z-10 grid items-center gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-8">
            <div className="max-w-xl lg:pb-7">
              <div className="landing-kicker mb-6 inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-[10px] font-medium uppercase tracking-[0.16em] text-ink-600"><Sparkles size={13} aria-hidden="true" />Cross-border commerce OS</div>
              <h1 className="landing-hero-title text-[40px] font-semibold leading-[1.08] tracking-[-0.045em] text-ink-900 sm:text-5xl lg:text-[58px]">让全球生意，<br /><span className="relative inline-block"><span className="landing-title-mark absolute -inset-x-2 bottom-1 h-5 rounded-full sm:h-6" aria-hidden="true" /><span className="relative">变得更简单。</span></span></h1>
              <p className="mt-6 max-w-lg text-base leading-7 text-ink-500">一个空间，连接你的模型、智能体与创作工具。<br className="hidden sm:block" />从选品、出图到文案与报表，让每一步工作自然衔接。</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row"><Link href="/register" className="landing-primary-action inline-flex min-h-12 items-center justify-center gap-3 rounded-full bg-ink-900 px-7 text-sm font-medium text-white shadow-soft transition-colors hover:bg-ink-800">立即免费试用<ArrowRight size={16} aria-hidden="true" /></Link><Link href="/studio" className="landing-secondary-action material-inset inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-cream-100 px-7 text-sm font-medium text-ink-700 transition-colors hover:bg-cream-200"><Layers3 size={16} aria-hidden="true" />探索创作画布</Link></div>
              <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[11px] text-ink-500"><span className="inline-flex items-center gap-1.5"><Check size={13} className="text-emerald-600" aria-hidden="true" />不需要信用卡</span><span className="inline-flex items-center gap-1.5"><Check size={13} className="text-emerald-600" aria-hidden="true" />30 秒注册</span><span className="inline-flex items-center gap-1.5"><Check size={13} className="text-emerald-600" aria-hidden="true" />5,000 积分免费用</span></div>
              <div className="mt-8 flex items-center gap-3 text-[11px] text-ink-400"><span className="landing-live-dot" aria-hidden="true" />系统在线 · 多模型可接入 <span className="h-3 w-px bg-cream-300" aria-hidden="true" /> 支持 Amazon、TikTok Shop、Shopify</div>
            </div>
            <div className="landing-stage relative min-w-0 lg:-mr-4"><HeroProductMockup /></div>
          </div>
          <div className="landing-hero-footer relative z-10 mt-9 grid gap-3 border-t border-cream-300/70 pt-4 text-[11px] text-ink-500 sm:grid-cols-3"><span className="inline-flex items-center gap-2"><Globe2 size={14} aria-hidden="true" />实时数据与来源可追溯</span><span className="inline-flex items-center gap-2"><Workflow size={14} aria-hidden="true" />多步骤任务自动编排</span><span className="inline-flex items-center gap-2 sm:justify-end"><ShieldCheck size={14} aria-hidden="true" />企业级权限与审计</span></div>
        </div>
      </section>
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { value: '30+', label: '运营工具，归于一处', tone: 'tone-lavender', icon: Zap },
            { value: '77', label: '内置 AI 工具与技能', tone: 'tone-butter', icon: Workflow },
            { value: '5', label: '大平台覆盖', tone: 'tone-mint', icon: Globe2 },
            { value: '5,000', label: '注册即送积分', tone: 'tone-peach', icon: Sparkles },
          ].map((stat) => { const Icon = stat.icon; return <div key={stat.label} className={`landing-stat-card group ${stat.tone} rounded-[20px] px-5 py-5`}><div className="flex items-start justify-between"><div className="text-3xl font-semibold tabular-nums tracking-tight text-ink-900">{stat.value}</div><Icon size={17} className="mt-1 text-ink-500 transition-transform duration-200 group-hover:scale-110" aria-hidden="true" /></div><div className="mt-2 text-xs text-ink-600">{stat.label}</div></div>; })}
        </div>
        <div className="landing-platform-row mt-9 flex flex-col items-center justify-center gap-4 text-xs text-ink-400 sm:flex-row"><span className="inline-flex items-center gap-2"><Network size={14} aria-hidden="true" />连接你的业务平台</span><div className="flex flex-wrap justify-center gap-x-6 gap-y-3 text-sm font-medium text-ink-500">{['Amazon', 'TikTok Shop', 'Temu', 'Walmart', 'Shopify', 'eBay'].map((p) => <span key={p}>{p}</span>)}</div></div>
      </section>
      <HowItWorks />
      <div id="features"><FeaturesGrid /></div>
      <TestimonialsCarousel />
      <MarketingFooter />
    </main>
  );
}
