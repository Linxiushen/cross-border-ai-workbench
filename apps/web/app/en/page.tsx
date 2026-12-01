import Link from 'next/link';
import type { Metadata } from 'next';
import { MarketingLogo } from '@/components/marketing-chrome';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

export const metadata: Metadata = {
  title: 'Neptune.AI · Cross-border e-commerce AI platform',
  description: 'One agent replaces 30+ tools. AI sourcing, AI imaging, listing generation, automated ops — for Amazon / TikTok Shop / Temu sellers.',
  alternates: {
    canonical: `${SITE_URL}/en`,
    languages: { 'zh-CN': `${SITE_URL}/`, 'en-US': `${SITE_URL}/en` },
  },
  openGraph: {
    title: 'Neptune.AI · Cross-border e-commerce AI',
    description: 'One chat box replaces 30+ tools for Amazon / TikTok sellers.',
    url: `${SITE_URL}/en`,
    locale: 'en_US',
    type: 'website',
  },
};

const FEATURES = [
  { title: 'AI Sourcing',          desc: 'Aggregate Amazon / TikTok / Temu data; surface high-sales low-review opportunities.' },
  { title: 'AI Imaging',           desc: '15 capabilities. From product photo to model swap to lifestyle scenes — 5 minutes per set.' },
  { title: 'Listing Generation',   desc: 'High-converting title + 5 bullets + description + search terms in one shot.' },
  { title: 'Competitor Analysis',  desc: '5,000 reviews summarized in seconds. Pain points and selling points exposed.' },
  { title: '24/7 Automation',      desc: 'Scheduled store audit, ad anomaly alerts, automated reports.' },
  { title: 'Multi-channel Sync',   desc: 'Amazon · Temu · Walmart — one edit, publish everywhere.' },
];

function Logo() {
  return <MarketingLogo />;
}

export default function EnLandingPage() {
  return (
    <main className="min-h-screen bg-cream-200 px-3 pb-3 sm:px-6 sm:pb-6">
      <nav className="pt-4">
        <div className="material-card max-w-6xl mx-auto rounded-[24px] bg-cream-100 px-4 py-4 sm:px-6 flex items-center justify-between gap-3">
          <Logo />
          <div className="flex items-center gap-2 text-sm">
            <Link href="/" className="hidden px-3 py-2 text-ink-500 hover:text-ink-900 sm:block">中文</Link>
            <Link href="/login" className="hidden px-4 py-2 text-ink-700 hover:text-ink-900 md:block">Sign in</Link>
            <Link href="/register" className="shrink-0 px-4 py-2.5 bg-ink-900 hover:bg-ink-800 text-white rounded-full text-xs sm:text-sm">
              Start free
            </Link>
          </div>
        </div>
      </nav>

      <section className="material-card max-w-6xl mx-auto mt-6 rounded-[32px] bg-white px-6 pt-16 pb-16 sm:pt-20 text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 mb-8 text-xs text-ink-600 bg-cream-200 border border-cream-400 rounded-full">
          <span className="w-1.5 h-1.5 bg-claude-500 rounded-full"></span>
          Built for cross-border sellers · private data · commercial models
        </div>
        <h1 className="text-4xl font-semibold sm:text-6xl leading-[1.15] tracking-tight text-ink-900">
          Make global commerce
          <br />
          <span className="tone-lavender inline-block rounded-[14px] px-3">simple.</span>
        </h1>
        <p className="mt-8 text-lg text-ink-600 max-w-2xl mx-auto leading-relaxed">
          Neptune.AI replaces 30+ cross-border ops tools with one chat box.
          AI sources products, generates images, writes listings, runs ads, builds reports.
        </p>
        <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
          <Link href="/register" className="px-7 py-3 bg-ink-900 hover:bg-ink-800 text-cream-50 rounded-full font-medium text-sm">
            Try it free
          </Link>
          <Link href="/studio" className="material-inset px-7 py-3 bg-cream-100 hover:bg-cream-200 text-ink-700 rounded-full text-sm">
            Live demo
          </Link>
        </div>
        <p className="mt-6 text-xs text-ink-400">No credit card · 30-second signup</p>
      </section>

      <section className="max-w-5xl mx-auto px-6 py-20">
        <div className="text-center mb-14">
          <h2 className="text-3xl font-semibold tracking-tight text-ink-900">Six core capabilities</h2>
          <p className="mt-3 text-ink-500">Each one shipped to solve a real seller problem</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {FEATURES.map((f, idx) => (
            <div key={f.title} className={`material-card rounded-[24px] p-7 ${['tone-lavender', 'tone-butter', 'tone-mint', 'tone-peach', 'bg-white', 'tone-lavender'][idx]}`}>
              <div className="mb-7 text-xs tabular-nums text-ink-500">0{idx + 1}</div>
              <h3 className="text-lg font-semibold text-ink-900">{f.title}</h3>
              <p className="mt-3 text-sm text-ink-600 leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="material-card max-w-3xl mx-auto mb-12 rounded-[28px] bg-white px-6 py-14 text-center">
        <blockquote className="text-xl font-medium text-ink-800 leading-relaxed">
          "Reports that took a week now finish during lunch break."
        </blockquote>
        <div className="mt-6 text-sm text-ink-500">Sarah T. · Home goods brand operator</div>
      </section>

      <footer className="material-card max-w-6xl mx-auto rounded-[24px] bg-white">
        <div className="px-6 py-8 flex flex-col sm:flex-row gap-5 items-center justify-between text-xs text-ink-400">
          <div>© 2026 Neptune.AI</div>
          <div className="flex gap-5">
            <Link href="/" className="hover:text-ink-700">中文</Link>
            <Link href="/login" className="hover:text-ink-700">Sign in</Link>
            <Link href="/register" className="hover:text-ink-700">Sign up</Link>
            <Link href="/blog" className="hover:text-ink-700">Blog</Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
