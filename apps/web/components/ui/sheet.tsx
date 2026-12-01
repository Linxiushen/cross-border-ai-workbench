'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useIsMobile } from '@/lib/use-media-query';

interface SheetProps {
  open: boolean;
  onClose: () => void;
  side?: 'right' | 'bottom';
  title?: React.ReactNode;
  children: React.ReactNode;
  widthClass?: string;
  fullScreenOnMobile?: boolean;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({
  open,
  onClose,
  side = 'right',
  title,
  children,
  widthClass = 'w-[480px]',
  fullScreenOnMobile = false,
}: SheetProps) {
  const isMobile = useIsMobile();
  const effectiveSide: 'right' | 'bottom' = isMobile ? 'bottom' : side;
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const [dragY, setDragY] = useState(0);
  const dragStartY = useRef<number | null>(null);
  const dragging = useRef(false);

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
      // Restore focus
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

  // Reset drag state when open changes
  useEffect(() => {
    if (!open) {
      setDragY(0);
      dragStartY.current = null;
      dragging.current = false;
    }
  }, [open]);

  const onHandlePointerDown = useCallback((e: React.PointerEvent) => {
    dragging.current = true;
    dragStartY.current = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }, []);

  const onHandlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current || dragStartY.current == null) return;
    const delta = e.clientY - dragStartY.current;
    setDragY(delta > 0 ? delta : 0);
  }, []);

  const onHandlePointerEnd = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      const delta =
        dragStartY.current != null ? e.clientY - dragStartY.current : 0;
      dragging.current = false;
      dragStartY.current = null;
      if (delta > 80) {
        onClose();
      } else {
        setDragY(0);
      }
    },
    [onClose],
  );

  if (!open) return null;

  const panelBase =
    'fixed z-[120] bg-cream-50 text-ink-700 shadow-card flex flex-col transition-transform duration-200 ease-out motion-reduce:transition-none';
  const panelBottom = cn(
    panelBase,
    'left-0 right-0 bottom-0 rounded-t-2xl',
    fullScreenOnMobile ? 'top-0 rounded-none' : 'max-h-[90vh]',
  );
  const panelRight = cn(
    panelBase,
    'top-3 bottom-3 right-3 rounded-[28px] border border-white/80',
    widthClass,
    'max-w-full',
  );

  const isBottom = effectiveSide === 'bottom';
  const panelStyle =
    isBottom && dragY > 0
      ? ({ transform: `translateY(${dragY}px)` } as React.CSSProperties)
      : undefined;

  return (
    <div
      className="fixed inset-0 z-[115] bg-scrim/40 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className={isBottom ? panelBottom : panelRight}
        style={panelStyle}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : '侧边栏'}
      >
        {isBottom && (
          <div
            className="pt-2 pb-1 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
            aria-hidden
            onPointerDown={onHandlePointerDown}
            onPointerMove={onHandlePointerMove}
            onPointerUp={onHandlePointerEnd}
            onPointerCancel={onHandlePointerEnd}
          >
            <span className="block h-1 w-10 rounded-full bg-cream-500/70" />
          </div>
        )}
        <div className="flex items-center justify-between gap-3 px-6 pt-4 pb-4 border-b border-cream-200">
          <div
            id={titleId}
            className="min-w-0 flex-1 font-sans text-base font-semibold text-ink-900 truncate"
          >
            {title}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className={cn(
              'shrink-0 inline-flex items-center justify-center w-10 h-10 -mr-2 rounded-full bg-cream-100 text-ink-500',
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

export function SheetBody({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>;
}

export function SheetFooter({ className, children }: { className?: string; children: React.ReactNode }) {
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
