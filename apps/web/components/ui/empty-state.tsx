'use client';

import React from 'react';
import Link from 'next/link';

/**
 * EmptyState —— 共享的空状态原语,统一 cream / ink / claude-orange 配色与字体节奏。
 *
 * 注意: `components/ui/primitives.tsx` 里也有一个旧版 EmptyState (emoji 风),那是先前
 * 仅用于个别页面的最小实现。新代码请用这里这个版本,提供 variant + action(href|onClick) + icon 节点槽位。
 *
 * 用法:
 *   <EmptyState
 *     variant="card"
 *     icon={<EmptyInbox />}
 *     title="Watchlist 是空的"
 *     description="把高分 niche 加入观察清单,每天监控分数变动"
 *     action={{ label: '去发现选品', href: '/opportunity-finder' }}
 *   />
 */

type Variant = 'default' | 'compact' | 'card';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: { label: string; onClick?: () => void; href?: string };
  variant?: Variant;
  className?: string;
}

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  variant = 'default',
  className,
}: EmptyStateProps) {
  if (variant === 'compact') {
    return (
      <div
        role="status"
        className={cx(
          'flex items-center gap-3 px-4 py-3 text-sm text-ink-600',
          className,
        )}
      >
        {icon && (
          <span className="shrink-0 inline-flex w-8 h-8 items-center justify-center rounded-full bg-cream-100 text-claude-orange">
            {icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="font-medium text-ink-700 truncate">{title}</div>
          {description && (
            <div className="text-xs text-ink-500 truncate">{description}</div>
          )}
        </div>
        {action && <EmptyStateAction action={action} compact />}
      </div>
    );
  }

  const wrapperClass =
    variant === 'card'
      ? 'rounded-2xl border border-ink-100 bg-white p-8'
      : 'p-8';

  return (
    <div
      role="status"
      className={cx(
        'flex flex-col items-center justify-center text-center',
        wrapperClass,
        className,
      )}
    >
      {icon && (
        <div
          aria-hidden
          className="mb-4 inline-flex h-16 w-16 items-center justify-center rounded-full bg-cream-100 text-claude-orange"
        >
          {icon}
        </div>
      )}
      <h3 className="font-serif text-lg font-semibold text-ink-700">{title}</h3>
      {description && (
        <p className="mt-1.5 text-sm text-ink-500 max-w-prose leading-relaxed">
          {description}
        </p>
      )}
      {action && (
        <div className="mt-5">
          <EmptyStateAction action={action} />
        </div>
      )}
    </div>
  );
}

function EmptyStateAction({
  action,
  compact = false,
}: {
  action: NonNullable<EmptyStateProps['action']>;
  compact?: boolean;
}) {
  const cls = cx(
    'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium',
    'bg-claude-orange text-white shadow-soft transition-all duration-150',
    'hover:bg-claude-600 hover:-translate-y-[1px] hover:shadow-lift',
    'active:translate-y-0 active:shadow-soft',
    'focus-visible:outline-none focus-visible:shadow-ringClaude',
    // 触摸目标 >= 44px (min-h),compact 也保持可点
    compact ? 'min-h-[44px] px-3 py-2 text-xs' : 'min-h-[44px] px-5 py-2.5 text-sm',
  );
  if (action.href) {
    return (
      <Link href={action.href} className={cls}>
        {action.label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={action.onClick} className={cls}>
      {action.label}
    </button>
  );
}

/* ─── 内置 icon —— 32x32, stroke=currentColor ─────────────────── */

export function EmptyInbox() {
  return (
    <svg
      width="32"
      height="32"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" />
    </svg>
  );
}

export function EmptySearch() {
  return (
    <svg
      width="32"
      height="32"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
      <line x1="8.5" y1="8.5" x2="13.5" y2="13.5" />
      <line x1="13.5" y1="8.5" x2="8.5" y2="13.5" />
    </svg>
  );
}

export function EmptyError() {
  return (
    <svg
      width="32"
      height="32"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}
