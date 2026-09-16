'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

export const NAV_START_EVENT = 'neptune:nav-start';

export function fireNavStart() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(NAV_START_EVENT));
  }
}

export function RouteProgress() {
  const pathname = usePathname();
  const [progress, setProgress] = useState(-1);
  const prevPath = useRef(pathname);
  const timers = useRef<number[]>([]);

  const clearTimers = () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  };

  useEffect(() => {
    const handler = () => {
      clearTimers();
      setProgress(15);
      timers.current.push(window.setTimeout(() => setProgress(45), 120));
      timers.current.push(window.setTimeout(() => setProgress(70), 400));
      timers.current.push(window.setTimeout(() => setProgress(88), 1200));
      timers.current.push(window.setTimeout(() => setProgress(94), 3000));
    };
    window.addEventListener(NAV_START_EVENT, handler);
    return () => {
      window.removeEventListener(NAV_START_EVENT, handler);
      clearTimers();
    };
  }, []);

  useEffect(() => {
    if (pathname === prevPath.current) return;
    prevPath.current = pathname;
    clearTimers();
    setProgress(100);
    const t = window.setTimeout(() => setProgress(-1), 240);
    return () => window.clearTimeout(t);
  }, [pathname]);

  if (progress < 0) return null;

  return (
    <div className="fixed top-0 inset-x-0 z-[100] pointer-events-none" aria-hidden>
      <div
        className="h-[2px] bg-claude-orange ease-out shadow-[0_0_8px_rgba(204,120,92,0.55)]"
        style={{
          width: `${progress}%`,
          opacity: progress >= 100 ? 0 : 1,
          transition: progress >= 100 ? 'opacity 240ms linear' : 'width 220ms cubic-bezier(0.4,0,0.2,1)',
        }}
      />
    </div>
  );
}
