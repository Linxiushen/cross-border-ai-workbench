'use client';

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { ModalBody, ModalFooter, ResponsiveModal } from './responsive-modal';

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
  id: number;
  resolve: (v: boolean) => void;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState<PendingState | null>(null);
  const pendingRef = useRef<PendingState | null>(null);
  const sequenceRef = useRef(0);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const descriptionId = useId();

  const confirm = useCallback<ConfirmFn>((opts) => {
    // Repeated clicks must not replace an unresolved confirmation.
    if (pendingRef.current) return Promise.resolve(false);
    const o: ConfirmOptions = typeof opts === 'string' ? { title: opts } : opts;
    return new Promise<boolean>((resolve) => {
      pendingRef.current = { ...o, id: ++sequenceRef.current, resolve };
      setPending(pendingRef.current);
    });
  }, []);

  useEffect(() => {
    _confirm = confirm;
    return () => {
      if (_confirm === confirm) _confirm = null;
      pendingRef.current?.resolve(false);
      pendingRef.current = null;
    };
  }, [confirm]);

  const close = (v: boolean) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(v);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <ResponsiveModal key={pending.id} open title={pending.title} onClose={() => close(false)}
          maxWidthClass="max-w-sm" mobileFullscreen={false} role="alertdialog"
          initialFocusRef={cancelRef} descriptionId={pending.body ? descriptionId : undefined}>
            {pending.body && <ModalBody><p id={descriptionId} className="text-sm text-ink-500 leading-relaxed">{pending.body}</p></ModalBody>}
            <ModalFooter>
              <button
                ref={cancelRef}
                type="button"
                onClick={() => close(false)}
                className="min-h-11 px-4 py-2.5 text-sm text-ink-600 bg-cream-100 hover:bg-cream-200 rounded-full focus-visible:outline-none focus-visible:shadow-ringClaude"
              >
                {pending.cancelText ?? '取消'}
              </button>
              <button
                type="button"
                onClick={() => close(true)}
                className={`min-h-11 px-4 py-2.5 text-sm font-medium text-white rounded-full focus-visible:outline-none focus-visible:shadow-ringClaude ${
                  pending.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-claude-orange hover:bg-claude-600'
                }`}
              >
                {pending.confirmText ?? '确认'}
              </button>
            </ModalFooter>
        </ResponsiveModal>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  // 无 Provider 时降级到原生 confirm,保证不崩
  return ctx ?? ((opts) => Promise.resolve(window.confirm(typeof opts === 'string' ? opts : opts.title)));
}
