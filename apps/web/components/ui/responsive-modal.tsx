'use client';

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { useIsMobile } from '@/lib/use-media-query';
import { attachModalLayer } from '@/lib/modal-layer';

interface ResponsiveModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  maxWidthClass?: string;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  mobileFullscreen?: boolean;
  role?: 'dialog' | 'alertdialog';
  descriptionId?: string;
}

export function ResponsiveModal({
  open,
  onClose,
  title,
  children,
  maxWidthClass = 'max-w-md',
  initialFocusRef,
  mobileFullscreen = true,
  role = 'dialog',
  descriptionId,
}: ResponsiveModalProps) {
  const isMobile = useIsMobile();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();

  useEffect(() => {
    if (!open || !panelRef.current || !overlayRef.current) return;
    return attachModalLayer(panelRef.current, overlayRef.current,
      () => onCloseRef.current(), initialFocusRef?.current ?? closeBtnRef.current);
  }, [open, initialFocusRef]);

  if (!open || typeof document === 'undefined') return null;

  const fullscreen = isMobile && mobileFullscreen;
  const panelMobile = 'fixed inset-0 m-0 rounded-none w-full max-w-none';
  const panelDesktop = cn(
    'relative w-full rounded-[28px] shadow-card my-auto',
    maxWidthClass,
  );

  return createPortal(
    <div
      ref={overlayRef}
      className={cn(
        'fixed inset-0 z-[115] bg-scrim/40 backdrop-blur-sm',
        fullscreen ? 'flex items-stretch justify-center' : 'flex items-center justify-center p-4',
      )}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className={cn(
          'bg-cream-50 text-ink-700 border border-white/80 flex flex-col overflow-hidden',
          'transition-transform duration-200 ease-out motion-reduce:transition-none',
          fullscreen ? panelMobile : panelDesktop,
          fullscreen ? 'max-h-[100dvh]' : 'max-h-[90dvh]',
        )}
        onClick={(e) => e.stopPropagation()}
        tabIndex={-1}
        role={role}
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : '对话框'}
        aria-describedby={descriptionId}
      >
        <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-4 border-b border-cream-200">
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
    </div>, document.body,
  );
}

export function ModalBody({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('px-6 py-5', className)}>{children}</div>;
}

export function ModalFooter({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        'sticky bottom-0 mt-auto bg-cream-50/95 backdrop-blur border-t border-cream-200 px-6 py-4 flex flex-wrap items-center justify-end gap-2',
        className,
      )}
    >
      {children}
    </div>
  );
}
