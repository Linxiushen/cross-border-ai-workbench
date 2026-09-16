'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from '@/components/ui/toast';

/**
 * Public Help Center index.
 *
 * Lives at /app/help/page.tsx — *not* inside the (app) route group on
 * purpose, so it inherits the minimal root layout (no sidebar, no auth
 * gating) and can be reached when the user is logged out or when the
 * authenticated shell itself is broken.
 *
 * Fetches /api/v1/help/articles which returns articles already grouped
 * by category. The page is purely presentational + a tiny search filter.
 */

interface ArticleMeta {
  slug: string;
  title: string;
  category: string;
  summary: string;
  updatedAt: string;
}

interface CategoryGroup {
  key: string;
  label: { zh: string; en: string };
  items: ArticleMeta[];
}

interface HelpIndex {
  total: number;
  categories: CategoryGroup[];
}

function PublicNav() {
  return (
    <nav className="border-b border-cream-400/60 bg-cream-100/95 backdrop-blur sticky top-0 z-10">
      <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
        <Link href="/" className="font-serif text-xl text-ink-900">
          Neptune.AI
        </Link>
        <div className="flex items-center gap-1 text-sm">
          <Link href="/help" className="px-3 py-1.5 text-ink-900 font-medium">
            Help
          </Link>
          <Link href="/status" className="px-3 py-1.5 text-ink-600 hover:text-ink-900">
            Status
          </Link>
          <Link href="/changelog" className="px-3 py-1.5 text-ink-600 hover:text-ink-900">
            Changelog
          </Link>
          <Link
            href="/login"
            className="ml-2 px-4 py-1.5 bg-claude-orange text-white rounded-md hover:opacity-90 transition-opacity"
          >
            登录
          </Link>
        </div>
      </div>
    </nav>
  );
}

function HelpIndexInner() {
  const [data, setData] = useState<HelpIndex | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/v1/help/articles', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as HelpIndex;
        if (!cancelled) setData(json);
      } catch (e: any) {
        toast.error(`无法加载帮助中心: ${e.message ?? e}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = (() => {
    if (!data) return null;
    if (!q.trim()) return data.categories;
    const needle = q.trim().toLowerCase();
    return data.categories
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (a) =>
            a.title.toLowerCase().includes(needle) ||
            a.summary.toLowerCase().includes(needle),
        ),
      }))
      .filter((g) => g.items.length > 0);
  })();

  return (
    <main className="min-h-screen bg-cream-100 text-ink-900">
      <PublicNav />
      <section className="max-w-5xl mx-auto px-6 pt-16 pb-12">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium">
          Help Center
        </div>
        <h1 className="font-serif text-4xl mt-2">如何使用 Neptune.AI</h1>
        <p className="text-ink-600 mt-3 max-w-2xl">
          从注册到 Amazon 接入，从积分计费到故障排查 —— 我们把最常被问到的
          {data ? ` ${data.total} ` : ' '}
          篇文档整理在这里。
        </p>
        <div className="mt-8 max-w-xl">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索文档..."
            aria-label="搜索帮助文档"
            className="w-full px-4 py-3 bg-white border border-cream-400 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-claude-orange/40"
          />
        </div>
      </section>

      <section className="max-w-5xl mx-auto px-6 pb-24">
        {loading && (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-28 bg-cream-200/60 rounded-xl animate-pulse"
                aria-hidden
              />
            ))}
          </div>
        )}
        {!loading && filtered && filtered.length === 0 && (
          <div className="text-center py-16 text-ink-500">
            没有匹配 <span className="font-mono">"{q}"</span> 的文档。
          </div>
        )}
        {!loading && filtered && filtered.length > 0 && (
          <div className="space-y-10">
            {filtered.map((group) => (
              <div key={group.key}>
                <h2 className="font-serif text-xl text-ink-900 mb-4 flex items-baseline gap-2">
                  {group.label.zh}
                  <span className="text-[11px] text-ink-400 font-sans">
                    {group.items.length} 篇
                  </span>
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {group.items.map((a) => (
                    <Link
                      key={a.slug}
                      href={`/help/${a.slug}`}
                      prefetch
                      className="group p-5 bg-white border border-cream-400/70 rounded-xl shadow-soft hover:border-claude-orange/40 hover:shadow-md transition-all"
                    >
                      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">
                        {a.updatedAt}
                      </div>
                      <h3 className="font-serif text-lg text-ink-900 mt-1 group-hover:text-claude-orange transition-colors">
                        {a.title}
                      </h3>
                      <p className="text-sm text-ink-600 mt-2 line-clamp-2">{a.summary}</p>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="border-t border-cream-400/60 py-8">
        <div className="max-w-5xl mx-auto px-6 text-xs text-ink-400 flex justify-between">
          <div>© Neptune.AI</div>
          <div className="flex gap-4">
            <Link href="/status" className="hover:text-ink-900">
              Status
            </Link>
            <Link href="/changelog" className="hover:text-ink-900">
              Changelog
            </Link>
          </div>
        </div>
      </footer>
    </main>
  );
}

export default function HelpIndexPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-cream-100" />}>
      <HelpIndexInner />
    </Suspense>
  );
}
