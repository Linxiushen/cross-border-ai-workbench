'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

/**
 * 用样式化的异步确认弹窗替代刺眼的 window.confirm()。
 *   const confirm = useConfirm();
 *   if (await confirm({ title: '确认发送?', confirmText: '发送', danger: true })) { ... }
 * 也支持 await confirm('确认?') 的简写。
 */

interface ConfirmOptions {
  title: string;
  body?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}
type ConfirmFn = (opts: ConfirmOptions | string) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

// 模块级命令式入口 —— `import { confirmDialog }` 在任意处理器里 await 调用,无需 hook。
let _confirm: ConfirmFn | null = null;
export const confirmDialog: ConfirmFn = (opts) =>
  _confirm ? _confirm(opts) : Promise.resolve(window.confirm(typeof opts === 'string' ? opts : opts.title));

interface PendingState extends ConfirmOptions {
  resolve: (v: boolean) => void;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState<PendingState | null>(null);

  const confirm = useCallback<ConfirmFn>((opts) => {
    const o: ConfirmOptions = typeof opts === 'string' ? { title: opts } : opts;
    return new Promise<boolean>((resolve) => setPending({ ...o, resolve }));
  }, []);

  useEffect(() => {
    _confirm = confirm;
    return () => { if (_confirm === confirm) _confirm = null; };
  }, [confirm]);

  const close = (v: boolean) => {
    pending?.resolve(v);
    setPending(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-ink-900/40 px-4"
          onClick={() => close(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-sm bg-white border border-cream-400 rounded-2xl shadow-xl p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-serif text-lg text-ink-900">{pending.title}</h2>
            {pending.body && <p className="text-sm text-ink-500 mt-2 leading-relaxed">{pending.body}</p>}
            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                onClick={() => close(false)}
                className="px-4 py-2 text-sm text-ink-600 hover:bg-cream-200/70 rounded-lg"
              >
                {pending.cancelText ?? '取消'}
              </button>
              <button
                autoFocus
                onClick={() => close(true)}
                className={`px-4 py-2 text-sm font-medium text-white rounded-lg ${
                  pending.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-claude-orange hover:bg-claude-600'
                }`}
              >
                {pending.confirmText ?? '确认'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  // 无 Provider 时降级到原生 confirm,保证不崩
  return ctx ?? ((opts) => Promise.resolve(window.confirm(typeof opts === 'string' ? opts : opts.title)));
}
