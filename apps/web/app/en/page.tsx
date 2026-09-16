import Link from 'next/link';
import type { Metadata } from 'next';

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
  return (
    <span className="inline-flex items-center gap-2">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="9" stroke="rgb(204,120,92)" strokeWidth="1.5" />
        <path d="M5 11.5C8 9 10 9 12 11.5C14 14 16 14 19 11.5" stroke="rgb(204,120,92)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="12" cy="12" r="1.4" fill="rgb(204,120,92)" />
      </svg>
      <span className="font-serif text-xl tracking-tightish">Neptune.AI</span>
    </span>
  );
}

export default function EnLandingPage() {
  return (
    <main className="min-h-screen">
      <nav className="border-b border-cream-400/60">
        <div className="max-w-6xl mx-auto px-6 py-5 flex items-center justify-between">
          <Logo />
          <div className="flex items-center gap-2 text-sm">
            <Link href="/" className="px-3 py-2 text-ink-500 hover:text-ink-900">中文</Link>
            <Link href="/login" className="px-4 py-2 text-ink-700 hover:text-ink-900">Sign in</Link>
            <Link href="/register" className="px-4 py-2 bg-claude-500 hover:bg-claude-600 text-white rounded-md">
              Start free · 5,000 credits
            </Link>
          </div>
        </div>
      </nav>

      <section className="max-w-4xl mx-auto px-6 pt-28 pb-20 text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 mb-8 text-xs text-ink-600 bg-cream-200 border border-cream-400 rounded-full">
          <span className="w-1.5 h-1.5 bg-claude-500 rounded-full"></span>
          Built for cross-border sellers · private data · commercial models
        </div>
        <h1 className="font-serif text-6xl leading-[1.05] tracking-tightish text-ink-900">
          Make global commerce
          <br />
          <span className="text-claude-600">simple.</span>
        </h1>
        <p className="mt-8 text-lg text-ink-600 max-w-2xl mx-auto leading-relaxed">
          Neptune.AI replaces 30+ cross-border ops tools with one chat box.
          AI sources products, generates images, writes listings, runs ads, builds reports.
        </p>
        <div className="mt-12 flex gap-3 justify-center">
          <Link href="/register" className="px-7 py-3 bg-ink-900 hover:bg-ink-800 text-cream-50 rounded-md font-medium">
            Try it free
          </Link>
          <Link href="/studio" className="px-7 py-3 border border-cream-400 hover:border-ink-400 text-ink-700 rounded-md">
            Live demo
          </Link>
        </div>
        <p className="mt-6 text-xs text-ink-400">No credit card · 30-second signup</p>
      </section>

      <section className="max-w-5xl mx-auto px-6 py-20">
        <div className="text-center mb-14">
          <h2 className="font-serif text-3xl text-ink-900">Six core capabilities</h2>
          <p className="mt-3 text-ink-500">Each one shipped to solve a real seller problem</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-px bg-cream-400/60 border border-cream-400/60 rounded-xl overflow-hidden">
          {FEATURES.map((f) => (
            <div key={f.title} className="bg-cream-100 p-7 hover:bg-cream-50 transition-colors">
              <h3 className="font-serif text-xl text-ink-900">{f.title}</h3>
              <p className="mt-3 text-sm text-ink-600 leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="max-w-3xl mx-auto px-6 py-24 text-center">
        <blockquote className="font-serif text-2xl text-ink-800 leading-relaxed">
          "Reports that took a week now finish during lunch break."
        </blockquote>
        <div className="mt-6 text-sm text-ink-500">Sarah T. · Home goods brand operator</div>
      </section>

      <footer className="border-t border-cream-400/60">
        <div className="max-w-6xl mx-auto px-6 py-10 flex items-center justify-between text-xs text-ink-400">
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
