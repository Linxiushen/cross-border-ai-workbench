'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';

/** Coordinate explicit draft dismissal and same-tab navigation without patching the router. */
export function useUnsavedDelivery(dirty: boolean, busy = false, onNavigateDiscard?: () => void) {
  const router = useRouter();
  const confirming = useRef(false);
  const mounted = useRef(true);
  const approvedNavigation = useRef(false);
  const state = useRef({ dirty, busy, onNavigateDiscard });
  state.current = { dirty, busy, onNavigateDiscard };

  useEffect(() => {
    mounted.current = true;
    const onPageShow = () => { approvedNavigation.current = false; };
    window.addEventListener('pageshow', onPageShow);
    return () => {
      mounted.current = false;
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  useEffect(() => {
    if (!dirty && !busy) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (approvedNavigation.current) { approvedNavigation.current = false; return; }
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, busy]);

  const requestClose = useCallback(async (leave: () => void) => {
    if (state.current.busy || confirming.current) return;
    if (!state.current.dirty) { leave(); return; }
    confirming.current = true;
    try {
      const discard = await confirmDialog({
        title: '放弃未保存的修改？',
        body: '当前内容还没有保存。继续编辑可保留本次输入；放弃后无法恢复。',
        cancelText: '继续编辑', confirmText: '放弃修改', danger: true,
      });
      if (discard && mounted.current && !state.current.busy) leave();
    } finally {
      confirming.current = false;
    }
  }, []);

  useEffect(() => {
    if (!dirty && !busy) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!anchor || anchor.hasAttribute('download') || anchor.getAttribute('aria-disabled') === 'true') return;
      const target = anchor.getAttribute('target');
      if (target && target.toLowerCase() !== '_self') return;
      let destination: URL;
      try { destination = new URL(anchor.getAttribute('href')!, window.location.href); }
      catch { return; }
      if (!/^https?:$/.test(destination.protocol)) return;
      const current = window.location;
      const sameOrigin = destination.origin === current.origin;
      if (sameOrigin && destination.pathname === current.pathname && destination.search === current.search) return;
      // Capture runs before Next Link's handler, so the draft decides navigation.
      event.preventDefault();
      event.stopPropagation();
      void requestClose(() => {
        state.current.onNavigateDiscard?.();
        if (sameOrigin) router.push(`${destination.pathname}${destination.search}${destination.hash}`);
        else {
          approvedNavigation.current = true;
          try { window.location.assign(destination.href); }
          catch {
            approvedNavigation.current = false;
            toast.error('无法打开该链接，请稍后重试。');
          }
        }
      });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [dirty, busy, requestClose, router]);

  return requestClose;
}
