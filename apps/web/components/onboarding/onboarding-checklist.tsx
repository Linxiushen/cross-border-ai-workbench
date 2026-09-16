'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Step {
  id: string;
  title: string;
  description: string;
  done: boolean;
  cta?: { label: string; href: string };
}

export function OnboardingChecklist() {
  const [data, setData] = useState<{ percent: number; steps: Step[] } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    api.onboardingProgress().then(setData as any).catch(() => {});
    if (typeof window !== 'undefined') {
      setDismissed(localStorage.getItem('neptune.onboarding.dismissed') === '1');
    }
  }, []);

  if (!data || dismissed) return null;
  if (data.percent === 100) {
    // 全部完成自动隐藏 + 标记
    if (typeof window !== 'undefined') localStorage.setItem('neptune.onboarding.dismissed', '1');
    return null;
  }

  const doneCount = data.steps.filter((s) => s.done).length;

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-6 mb-8">
      <div className="flex items-start justify-between mb-4">
        <div>
          <h2 className="font-serif text-lg text-ink-900">入门清单</h2>
          <p className="text-xs text-ink-500 mt-1">已完成 {doneCount} / {data.steps.length} 步 · {data.percent}%</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="text-xs text-ink-500 hover:text-ink-900 px-2 py-1"
          >
            {collapsed ? '展开' : '收起'}
          </button>
          <button
            onClick={() => {
              localStorage.setItem('neptune.onboarding.dismissed', '1');
              setDismissed(true);
            }}
            className="text-xs text-ink-400 hover:text-ink-700 px-2 py-1"
          >
            关闭
          </button>
        </div>
      </div>

      {/* progress bar */}
      <div className="w-full bg-cream-200 rounded-full h-1.5 overflow-hidden mb-5">
        <div
          className="h-full transition-all"
          style={{ width: `${data.percent}%`, background: 'var(--brand-color)' }}
        />
      </div>

      {!collapsed && (
        <ul className="space-y-2">
          {data.steps.map((s) => (
            <li
              key={s.id}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg ${
                s.done ? 'bg-emerald-50 border border-emerald-100' : 'bg-cream-50 border border-cream-300'
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] flex-shrink-0 ${
                  s.done ? 'bg-emerald-500 text-white' : 'border-2 border-cream-400 bg-white'
                }`}
              >
                {s.done && '✓'}
              </div>
              <div className="flex-1 min-w-0">
                <div className={`text-sm font-medium ${s.done ? 'text-ink-500 line-through' : 'text-ink-900'}`}>
                  {s.title}
                </div>
                <div className="text-xs text-ink-500 mt-0.5">{s.description}</div>
              </div>
              {!s.done && s.cta && (
                <Link
                  href={s.cta.href}
                  className="text-xs px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 rounded-md whitespace-nowrap"
                >
                  {s.cta.label} →
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
