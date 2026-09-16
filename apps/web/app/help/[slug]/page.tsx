'use client';

/**
 * Public help-article detail page. The index (/help) links to /help/<slug> but
 * that route was missing → every article link 404'd. The content already exists
 * server-side (GET /api/v1/help/articles/:slug, public), so this just renders it.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Article = {
  slug: string;
  title: string;
  category: string;
  summary: string;
  updatedAt: string;
  content: string;
};

function PublicNav() {
  return (
    <nav className="border-b border-cream-400/60 bg-cream-100/95 backdrop-blur sticky top-0 z-10">
      <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
        <Link href="/" className="font-serif text-xl text-ink-900">Neptune.AI</Link>
        <div className="flex items-center gap-1 text-sm">
          <Link href="/help" className="px-3 py-1.5 text-ink-900 font-medium">Help</Link>
          <Link href="/status" className="px-3 py-1.5 text-ink-600 hover:text-ink-900">Status</Link>
          <Link href="/changelog" className="px-3 py-1.5 text-ink-600 hover:text-ink-900">Changelog</Link>
          <Link href="/login" className="ml-2 px-4 py-1.5 bg-claude-orange text-white rounded-md hover:opacity-90 transition-opacity">登录</Link>
        </div>
      </div>
    </nav>
  );
}

export default function HelpArticlePage() {
  const pathname = usePathname();
  const slug = decodeURIComponent((pathname ?? '').split('/help/')[1] ?? '');
  const [article, setArticle] = useState<Article | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'notfound'>('loading');

  useEffect(() => {
    if (!slug) { setState('notfound'); return; }
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/v1/help/articles/${encodeURIComponent(slug)}`, { cache: 'no-store' });
        if (!r.ok) { if (!cancelled) setState('notfound'); return; }
        const data = await r.json();
        if (!cancelled) { setArticle(data); setState('ok'); }
      } catch {
        if (!cancelled) setState('notfound');
      }
    })();
    return () => { cancelled = true; };
  }, [slug]);

  return (
    <main className="min-h-screen bg-cream-100">
      <PublicNav />
      <article className="max-w-3xl mx-auto px-6 py-12">
        <Link href="/help" className="text-sm text-ink-500 hover:text-claude-orange">← 返回帮助中心</Link>
        {state === 'loading' && <div className="mt-8 text-ink-400">加载中…</div>}
        {state === 'notfound' && (
          <div className="mt-10 text-center">
            <div className="text-2xl mb-2 opacity-50">📄</div>
            <div className="text-ink-700 font-medium">没有找到这篇文章</div>
            <Link href="/help" className="mt-3 inline-block text-claude-orange hover:underline">回到帮助中心</Link>
          </div>
        )}
        {state === 'ok' && article && (
          <>
            <h1 className="mt-4 font-serif text-3xl text-ink-900 tracking-tightish">{article.title}</h1>
            {article.updatedAt && <div className="mt-1 text-xs text-ink-400">更新于 {article.updatedAt}</div>}
            <div className="mt-8 space-y-4 text-ink-800 leading-relaxed
                            [&_h1]:font-serif [&_h1]:text-2xl [&_h1]:text-ink-900 [&_h1]:mt-8 [&_h1]:mb-2
                            [&_h2]:font-serif [&_h2]:text-xl [&_h2]:text-ink-900 [&_h2]:mt-6 [&_h2]:mb-2
                            [&_h3]:font-medium [&_h3]:text-lg [&_h3]:text-ink-900 [&_h3]:mt-4
                            [&_p]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:space-y-1 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:space-y-1
                            [&_a]:text-claude-orange [&_a]:underline
                            [&_code]:bg-cream-200 [&_code]:px-1 [&_code]:rounded [&_code]:text-sm
                            [&_pre]:bg-ink-900 [&_pre]:text-cream-50 [&_pre]:p-4 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre]:text-sm
                            [&_table]:w-full [&_th]:text-left [&_th]:border-b [&_th]:border-cream-400 [&_td]:border-b [&_td]:border-cream-300 [&_td]:py-1.5
                            [&_blockquote]:border-l-2 [&_blockquote]:border-claude-300 [&_blockquote]:pl-4 [&_blockquote]:text-ink-600">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{article.content}</ReactMarkdown>
            </div>
          </>
        )}
      </article>
    </main>
  );
}
