'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

/**
 * 轻量 Toast 系统 —— 替代刺眼的 window.alert/confirm。
 *   const toast = useToast();
 *   toast.success('已保存'); toast.error('出错了'); toast.info('...');
 *
 * 无依赖、可访问（role=status / aria-live）、自动消失、可手动关闭。
 */

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  push: (kind: ToastKind, message: string, ttlMs?: number) => void;
  success: (message: string, ttlMs?: number) => void;
  error: (message: string, ttlMs?: number) => void;
  info: (message: string, ttlMs?: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

let seq = 0;

// 模块级命令式入口 —— 可在任意事件处理器里直接 `import { toast }` 调用,无需 hook。
// Provider 挂载时注册真实 push;未挂载时降级到 console。
let _push: ((kind: ToastKind, message: string, ttlMs?: number) => void) | null = null;
export const toast = {
  success: (m: string, t?: number) => (_push ? _push('success', m, t) : console.log('[toast]', m)),
  error: (m: string, t?: number) => (_push ? _push('error', m, t) : console.error('[toast]', m)),
  info: (m: string, t?: number) => (_push ? _push('info', m, t) : console.log('[toast]', m)),
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string, ttlMs = 4200) => {
      const id = ++seq;
      setItems((prev) => [...prev, { id, kind, message }]);
      if (ttlMs > 0) setTimeout(() => remove(id), ttlMs);
    },
    [remove],
  );

  // 注册命令式入口
  useEffect(() => {
    _push = push;
    return () => { if (_push === push) _push = null; };
  }, [push]);

  const api: ToastApi = {
    push,
    success: (m, t) => push('success', m, t),
    error: (m, t) => push('error', m, t),
    info: (m, t) => push('info', m, t),
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastViewport items={items} onClose={remove} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    // 没有 Provider 时安全降级到 console（避免崩溃）
    return {
      push: (_k, m) => console.warn('[toast]', m),
      success: (m) => console.log('[toast:success]', m),
      error: (m) => console.error('[toast:error]', m),
      info: (m) => console.log('[toast:info]', m),
    };
  }
  return ctx;
}

const KIND_STYLE: Record<ToastKind, { box: string; icon: string }> = {
  success: { box: 'bg-emerald-50 border-emerald-200 text-emerald-800', icon: '✓' },
  error: { box: 'bg-red-50 border-red-200 text-red-800', icon: '!' },
  info: { box: 'bg-white border-cream-400 text-ink-800', icon: 'ℹ' },
};

function ToastViewport({ items, onClose }: { items: ToastItem[]; onClose: (id: number) => void }) {
  return (
    <div
      className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 w-[min(92vw,360px)]"
      aria-live="polite"
      aria-atomic="false"
    >
      {items.map((t) => (
        <ToastCard key={t.id} item={t} onClose={() => onClose(t.id)} />
      ))}
    </div>
  );
}

function ToastCard({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => setShow(true));
    return () => cancelAnimationFrame(r);
  }, []);
  const s = KIND_STYLE[item.kind];
  return (
    <div
      role={item.kind === 'error' ? 'alert' : 'status'}
      className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 shadow-lift text-sm transition-[transform,opacity] duration-200 ${s.box} ${
        show ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
      }`}
    >
      <span className="mt-0.5 flex-shrink-0 w-5 h-5 rounded-full bg-white/60 grid place-items-center text-xs font-bold">
        {s.icon}
      </span>
      <span className="flex-1 leading-snug break-words">{item.message}</span>
      <button
        onClick={onClose}
        aria-label="关闭"
        className="flex-shrink-0 -mr-1 -mt-0.5 px-1 text-current/60 hover:text-current text-base leading-none"
      >
        ×
      </button>
    </div>
  );
}
