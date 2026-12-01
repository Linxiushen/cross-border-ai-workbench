'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, X } from 'lucide-react';
import { api } from '@/lib/api';

interface Step {
  id: string;
  title: string;
  description: string;
  done: boolean;
  cta?: { label: string; href: string };
}

interface ProgressData {
  percent: number;
  steps: Step[];
}

function normalizeProgress(value: unknown): ProgressData | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { percent?: unknown; steps?: unknown };
  if (!Array.isArray(raw.steps)) return null;

  const steps = raw.steps.filter((step): step is Step => {
    if (!step || typeof step !== 'object') return false;
    const candidate = step as Partial<Step>;
    const validCta = candidate.cta === undefined
      || (typeof candidate.cta === 'object'
        && candidate.cta !== null
        && typeof candidate.cta.label === 'string'
        && typeof candidate.cta.href === 'string');
    return validCta
      && typeof candidate.id === 'string'
      && typeof candidate.title === 'string'
      && typeof candidate.description === 'string'
      && typeof candidate.done === 'boolean';
  });
  if (steps.length === 0 && raw.steps.length > 0) return null;

  const fallback = steps.length === 0
    ? 0
    : Math.round((steps.filter((step) => step.done).length / steps.length) * 100);
  const percent = typeof raw.percent === 'number' && Number.isFinite(raw.percent)
    ? Math.min(100, Math.max(0, Math.round(raw.percent)))
    : fallback;
  return { percent, steps };
}

export function OnboardingChecklist() {
  const [data, setData] = useState<ProgressData | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    api.onboardingProgress()
      .then((value) => setData(normalizeProgress(value)))
      .catch(() => setData(null));
    if (typeof window !== 'undefined') {
      setDismissed(localStorage.getItem('neptune.onboarding.dismissed') === '1');
    }
  }, []);

  useEffect(() => {
    if (data?.percent === 100 && typeof window !== 'undefined') {
      localStorage.setItem('neptune.onboarding.dismissed', '1');
    }
  }, [data?.percent]);

  if (!data || dismissed) return null;
  if (data.percent === 100) return null;

  const doneCount = data.steps.filter((s) => s.done).length;

  return (
    <section className="mb-8 overflow-hidden rounded-lg border border-cream-400/70 bg-white" aria-labelledby="onboarding-checklist-title">
      <div className="flex items-start justify-between gap-4 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="onboarding-checklist-title" className="text-sm font-semibold text-ink-900">入门清单</h2>
            <p className="text-xs text-ink-500">{doneCount} / {data.steps.length} 已完成</p>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-cream-200" aria-hidden="true">
            <div
              className="h-full rounded-full bg-claude-500 transition-[width]"
              style={{ width: `${data.percent}%` }}
            />
          </div>
          <span className="sr-only">入门进度 {data.percent}%</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-500 hover:bg-cream-200 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
            aria-expanded={!collapsed}
            aria-label={collapsed ? '展开入门清单' : '收起入门清单'}
            title={collapsed ? '展开' : '收起'}
          >
            {collapsed ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
          </button>
          <button
            type="button"
            onClick={() => {
              localStorage.setItem('neptune.onboarding.dismissed', '1');
              setDismissed(true);
            }}
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-400 hover:bg-cream-200 hover:text-ink-800 focus-visible:outline-none focus-visible:shadow-ringClaude"
            aria-label="关闭入门清单"
            title="关闭"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      </div>

      {!collapsed && (
        <ul className="divide-y divide-cream-300 border-t border-cream-300">
          {data.steps.map((s) => (
            <li
              key={s.id}
              className="flex min-w-0 items-center gap-3 px-4 py-3"
            >
              <div
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                  s.done ? 'bg-emerald-600 text-white' : 'border border-cream-500 bg-white'
                }`}
              >
                {s.done && <Check size={12} strokeWidth={2.5} aria-hidden />}
              </div>
              <div className="min-w-0 flex-1">
                <div className={`text-sm font-medium ${s.done ? 'text-ink-500' : 'text-ink-900'}`}>
                  {s.title}
                </div>
                <div className="mt-0.5 text-xs leading-5 text-ink-500">{s.description}</div>
              </div>
              {!s.done && s.cta && (
                <Link
                  href={s.cta.href}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-cream-400 bg-white px-2.5 text-xs font-medium text-ink-700 hover:border-ink-300 hover:bg-cream-50 focus-visible:outline-none focus-visible:shadow-ringClaude"
                >
                  {s.cta.label}
                  <ArrowRight size={13} aria-hidden />
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
