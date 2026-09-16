'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { request } from '@/lib/api';

/**
 * Dashboard banner — only shows on first visit if onboarding not complete.
 * Dismissal is local (localStorage). Server is the source of truth for is-complete.
 */
export function OnboardingBanner() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (localStorage.getItem('neptune.onboarding.banner.dismissed') === '1') return;
    request<{ isComplete: boolean; progressPercent: number }>('/onboarding/state')
      .then((s) => setShow(!s.isComplete))
      .catch(() => setShow(false));
  }, []);

  if (!show) return null;

  return (
    <div className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-claude-200 bg-claude-50 px-5 py-3.5">
      <div className="min-w-0">
        <div className="text-sm font-medium text-ink-900">完成你的入门</div>
        <div className="text-xs text-ink-600">5 步走完，激活整个工作台</div>
      </div>
      <div className="flex items-center gap-2">
        <Link
          href="/onboarding"
          className="inline-flex items-center gap-1 rounded-lg bg-claude-orange px-3.5 py-1.5 text-xs text-white shadow-soft hover:bg-claude-600 hover:-translate-y-[1px] transition-all"
        >
          继续入门
          <span aria-hidden>→</span>
        </Link>
        <button
          onClick={() => {
            localStorage.setItem('neptune.onboarding.banner.dismissed', '1');
            setShow(false);
          }}
          className="text-[11px] text-ink-500 hover:text-ink-900 px-2 py-1"
        >
          稍后
        </button>
      </div>
    </div>
  );
}
