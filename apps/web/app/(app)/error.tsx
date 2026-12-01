'use client';

import { useEffect } from 'react';
import Link from 'next/link';

/**
 * (app) 段的错误边界 —— 某个页面渲染/数据抛错时,展示友好兜底而不是白屏。
 */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[app error boundary]', error);
  }, [error]);

  const isDev = process.env.NODE_ENV !== 'production';
  return (
    <div className="min-h-full flex items-center justify-center px-6 py-12 bg-cream-100">
      <div className="text-center max-w-2xl">
        <div className="text-5xl mb-4">🛠️</div>
        <h1 className="font-sans text-2xl text-ink-900 font-semibold">这个页面出了点问题</h1>
        <p className="text-sm text-ink-500 mt-2">
          页面加载时遇到错误。可以重试,或返回仪表盘。
        </p>
        {/* 开发模式:把错误信息亮出来,生产模式只给 digest */}
        {isDev && error?.message && (
          <details className="mt-5 text-left max-w-2xl mx-auto" open>
            <summary className="text-xs text-ink-500 cursor-pointer hover:text-ink-700">
              错误详情(仅开发模式可见)
            </summary>
            <pre className="mt-2 p-3 bg-red-50 border border-red-200 rounded-md text-[11px] text-red-700 overflow-x-auto whitespace-pre-wrap break-words">
              {error.message}
              {error.stack && '\n\n' + error.stack.split('\n').slice(0, 8).join('\n')}
            </pre>
          </details>
        )}
        {!isDev && error?.digest && (
          <div className="mt-3 text-[11px] text-ink-400 font-mono">digest: {error.digest}</div>
        )}
        <div className="mt-6 flex items-center justify-center gap-3">
          <button
            onClick={reset}
            className="px-5 py-2.5 bg-ink-900 hover:bg-ink-800 text-cream-50 rounded-lg text-sm font-medium"
          >
            重试
          </button>
          <Link
            href="/dashboard"
            className="px-5 py-2.5 border border-cream-400 hover:border-ink-400 text-ink-700 rounded-lg text-sm"
          >
            返回仪表盘
          </Link>
        </div>
      </div>
    </div>
  );
}
