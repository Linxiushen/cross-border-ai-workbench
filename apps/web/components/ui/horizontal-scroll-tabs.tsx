'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { cn } from '@/lib/cn';

export interface HorizontalScrollTab {
  key: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
}

interface HorizontalScrollTabsProps {
  tabs: HorizontalScrollTab[];
  active: string;
  onChange: (key: string) => void;
  className?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function HorizontalScrollTabs({
  tabs,
  active,
  onChange,
  className,
}: HorizontalScrollTabsProps) {
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Scroll active tab into view (smooth unless reduced motion)
  useEffect(() => {
    const el = btnRefs.current[active];
    if (!el) return;
    const smooth = !prefersReducedMotion();
    try {
      el.scrollIntoView({
        behavior: smooth ? 'smooth' : 'auto',
        block: 'nearest',
        inline: 'center',
      });
    } catch {
      /* no-op for non-supporting browsers */
    }
  }, [active]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
      let nextIdx: number | null = null;
      if (e.key === 'ArrowRight') {
        nextIdx = (idx + 1) % tabs.length;
      } else if (e.key === 'ArrowLeft') {
        nextIdx = (idx - 1 + tabs.length) % tabs.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = tabs.length - 1;
      }
      if (nextIdx == null) return;
      e.preventDefault();
      const nextTab = tabs[nextIdx];
      if (!nextTab) return;
      onChange(nextTab.key);
      // Focus the newly active tab on next tick (after re-render & roving tabindex update)
      window.setTimeout(() => {
        btnRefs.current[nextTab.key]?.focus();
      }, 0);
    },
    [tabs, onChange],
  );

  return (
    <div
      className={cn(
        'relative border-b border-cream-300',
        '-mx-4 md:mx-0',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-stretch gap-1 px-4 md:px-0',
          'overflow-x-auto md:overflow-visible',
          'snap-x snap-mandatory md:snap-none',
          'scrollbar-hide [scrollbar-width:none] [-ms-overflow-style:none]',
          '[&::-webkit-scrollbar]:hidden',
        )}
        role="tablist"
      >
        {tabs.map((tab, idx) => {
          const isActive = tab.key === active;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                btnRefs.current[tab.key] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              onClick={() => onChange(tab.key)}
              onKeyDown={(e) => onKeyDown(e, idx)}
              className={cn(
                'snap-start shrink-0 inline-flex items-center gap-1.5 whitespace-nowrap',
                'min-h-[44px] px-3 md:px-4 text-sm transition-colors motion-reduce:transition-none',
                'border-b-2 -mb-px',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude-orange rounded-t-sm',
                isActive
                  ? 'border-claude-orange text-ink-900 font-semibold'
                  : 'border-transparent text-ink-500 hover:text-ink-900 font-medium',
              )}
            >
              {tab.icon && <span className="shrink-0 inline-flex">{tab.icon}</span>}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
