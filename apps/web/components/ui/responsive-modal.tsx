'use client';

import { useEffect, useId, useRef } from 'react';
import { cn } from '@/lib/cn';
import { useIsMobile } from '@/lib/use-media-query';

interface ResponsiveModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  maxWidthClass?: string;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ResponsiveModal({
  open,
  onClose,
  title,
  children,
  maxWidthClass = 'max-w-md',
}: ResponsiveModalProps) {
  const isMobile = useIsMobile();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    previouslyFocused.current =
      (document.activeElement as HTMLElement | null) ?? null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const nodes = panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const activeEl = document.activeElement as HTMLElement | null;
      if (e.shiftKey && activeEl === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = window.setTimeout(() => closeBtnRef.current?.focus(), 0);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(t);
      const prev = previouslyFocused.current;
      if (prev && typeof prev.focus === 'function') {
        try {
          prev.focus();
        } catch {
          /* no-op */
        }
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  const panelMobile = 'fixed inset-0 m-0 rounded-none w-full max-w-none';
  const panelDesktop = cn(
    'relative w-full rounded-2xl shadow-card my-auto',
    maxWidthClass,
  );

  return (
    <div
      className={cn(
        'fixed inset-0 z-[115] bg-ink-900/40 backdrop-blur-sm',
        'flex items-stretch md:items-center justify-center md:p-4',
      )}
      onClick={onClose}
      aria-hidden="true"
    >
      <div
        ref={panelRef}
        className={cn(
          'bg-cream-50 text-ink-700 border border-cream-400 flex flex-col',
          'transition-transform duration-200 ease-out motion-reduce:transition-none',
          isMobile ? panelMobile : panelDesktop,
          isMobile && 'max-h-screen',
          !isMobile && 'max-h-[90vh]',
        )}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3 border-b border-cream-300">
          <div
            id={titleId}
            className="min-w-0 flex-1 font-serif text-base text-ink-900 truncate"
          >
            {title}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className={cn(
              'shrink-0 inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-lg text-ink-500',
              'hover:bg-cream-200/70 hover:text-ink-900',
              'focus-visible:outline-none focus-visible:shadow-ringClaude',
            )}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path
                d="M6 6l12 12M18 6L6 18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function ModalBody({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>;
}

export function ModalFooter({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        'sticky bottom-0 mt-auto bg-cream-50/95 backdrop-blur border-t border-cream-300 px-5 py-3 flex items-center justify-end gap-2',
        className,
      )}
    >
      {children}
    </div>
  );
}
