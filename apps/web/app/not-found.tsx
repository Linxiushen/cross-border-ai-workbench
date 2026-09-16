import Link from 'next/link';

/** 全站 404 —— 替代 Next 默认的朴素 404 页。 */
export default function NotFound() {
  return (
    <main className="min-h-screen flex items-center justify-center px-6 bg-cream-100">
      <div className="text-center max-w-md">
        <div className="font-serif text-6xl text-claude-500">404</div>
        <h1 className="font-serif text-2xl text-ink-900 mt-2">页面走丢了</h1>
        <p className="text-sm text-ink-500 mt-2">你访问的页面不存在,或已被移动。</p>
        <Link
          href="/"
          className="mt-6 inline-block px-5 py-2.5 bg-ink-900 hover:bg-ink-800 text-cream-50 rounded-lg text-sm font-medium"
        >
          返回首页
        </Link>
      </div>
    </main>
  );
}
