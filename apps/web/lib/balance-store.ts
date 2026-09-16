'use client';

/**
 * Balance Store —— 单一事实来源 (Zustand) 的"剩余 Credits"。
 *
 * 设计动机:
 *   - 顶层布局 (apps/web/app/(app)/layout.tsx) 之前把 credits 存在自己的 useState 里, 只在挂载时拉一次.
 *     聊天组件 (apps/web/components/agent/agent-chat.tsx) 每发一轮就会消费 credits, 但用户看到的余额不动 —
 *     这是 Stream C 要修复的"UI 不刷新"问题.
 *   - 把 credits 提升到全局 store, 任何组件都能:
 *       1) 订阅 (cred 一变, 余额药丸自动重渲)
 *       2) 主动 refetch (聊天 'done' 后调一次, 把最新值拉过来)
 *       3) 乐观更新 (后端 SSE 推 `billing_charged` 时直接 setCredits, 免去网络往返)
 *   - `changedKey` 单调递增 —— 余额药丸用它做闪一下的动画键, 只要值更新就会重新触发 CSS 动画.
 *     用 key 而不是布尔位的好处: 连续两次扣费都能触发动画, 不会因为状态没变化而被 React 跳过.
 *
 * 不持久化 —— 余额是后端的事实, 不写 localStorage; 刷新页面后 refetch.
 */

import { create } from 'zustand';
import { api } from '@/lib/api';

interface BalanceState {
  /** 当前余额；null 表示尚未首次拉到（首次挂载前的占位） */
  credits: number | null;
  /** 单调递增的 key —— 用来触发 UI flash 动画；任何 setCredits 都会让它 +1 */
  changedKey: number;
  /** 上次拉取错误（用于在 UI 上显示降级状态） */
  lastError: string | null;
  /** 直接设置余额（乐观更新 / SSE 推送场景）。会让 changedKey +1 触发闪动 */
  setCredits: (n: number) => void;
  /** 从后端拉一次最新余额并写回 store。失败时保持原值, 写 lastError */
  refetch: () => Promise<void>;
  /** 清空 store（登出时调） */
  reset: () => void;
}

export const useBalanceStore = create<BalanceState>((set, get) => ({
  credits: null,
  changedKey: 0,
  lastError: null,

  setCredits: (n: number) => {
    const prev = get().credits;
    // 即便相同也 +1 changedKey —— 保证扣费后即使两次余额相同（理论不可能但保险）也能 flash
    set({
      credits: n,
      changedKey: get().changedKey + 1,
      lastError: null,
    });
    // 同值不必额外做事; setCredits 的语义是"后端告诉我现在余额是 n"
    void prev;
  },

  refetch: async () => {
    try {
      const r = await api.balance();
      // 用 setCredits 走同一路径 —— 保证 changedKey 自增、动画一致触发
      get().setCredits(r.credits);
    } catch (err: any) {
      set({ lastError: err?.message ?? 'refetch failed' });
    }
  },

  reset: () => set({ credits: null, changedKey: 0, lastError: null }),
}));
