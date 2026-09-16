'use client';

import { useMemo } from 'react';
import { usePresence, type PresenceViewer } from '@/hooks/use-presence';

/**
 * PresenceAvatars —— 资源右上角浮动的"谁在看"头像条
 *
 * 设计:
 *   - 浮在编辑器头部右侧（fixed: false，容器要 relative）
 *   - 圆形 initials 头像，按 userId 去重；多于 5 个时折叠成 "+N"
 *   - hover 显示 email tooltip
 *   - 颜色 = email hash → 在 cream / ink 色板里固定一档，避免每次刷新跳色
 *
 * 用法:
 *   <PresenceAvatars resourceType="workflow" resourceId={id} />
 */

const MAX_AVATARS = 5;

// 与 globals.css 中的 cream / claude 调色板保持一致；保留 claude-orange 作为高亮
const PALETTE = [
  'bg-claude-orange text-white',
  'bg-amber-500 text-white',
  'bg-emerald-500 text-white',
  'bg-sky-500 text-white',
  'bg-violet-500 text-white',
  'bg-rose-500 text-white',
  'bg-teal-500 text-white',
  'bg-indigo-500 text-white',
];

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function initialsOf(email: string): string {
  if (!email) return '?';
  const local = email.split('@')[0] ?? email;
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length === 0) return email.slice(0, 2).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function colorOf(email: string): string {
  return PALETTE[hashStr(email) % PALETTE.length];
}

export interface PresenceAvatarsProps {
  resourceType: 'workflow' | 'prompt' | 'scan';
  resourceId: string;
  /** 自定义额外类，用来控制位置/边距 */
  className?: string;
  /** 隐藏 "1 人在编辑" 文本，只显示头像（紧凑场景） */
  hideLabel?: boolean;
}

export function PresenceAvatars({
  resourceType,
  resourceId,
  className = '',
  hideLabel = false,
}: PresenceAvatarsProps) {
  const { uniqueViewers, connected } = usePresence(resourceType, resourceId);

  // 显示的头像 + 折叠数
  const { shown, overflow } = useMemo(() => {
    const arr = uniqueViewers.slice(0, MAX_AVATARS);
    return { shown: arr, overflow: Math.max(0, uniqueViewers.length - arr.length) };
  }, [uniqueViewers]);

  if (uniqueViewers.length === 0) {
    return (
      <div
        className={`flex items-center gap-2 text-[11px] text-ink-400 ${className}`}
        aria-label="无人正在编辑"
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-ink-300'}`}
          title={connected ? '已连接' : '未连接'}
        />
        {!hideLabel && <span>仅你在此 / Only you</span>}
      </div>
    );
  }

  return (
    <div className={`flex items-center gap-2 ${className}`} aria-label="正在编辑的人">
      <div className="flex -space-x-2">
        {shown.map((v) => (
          <AvatarBubble key={v.sessionId} viewer={v} />
        ))}
        {overflow > 0 && (
          <div
            className="w-7 h-7 rounded-full bg-cream-200 text-ink-700 border-2 border-white text-[11px] flex items-center justify-center font-medium shadow-sm"
            title={`还有 ${overflow} 位`}
          >
            +{overflow}
          </div>
        )}
      </div>
      {!hideLabel && (
        <span className="text-[11px] text-ink-500">
          {uniqueViewers.length} 人在编辑 · {uniqueViewers.length} viewing
        </span>
      )}
      <span
        className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-amber-400'}`}
        title={connected ? 'SSE 已连接' : 'SSE 重连中'}
      />
    </div>
  );
}

function AvatarBubble({ viewer }: { viewer: PresenceViewer }) {
  const initials = initialsOf(viewer.userEmail);
  const color = colorOf(viewer.userEmail);
  return (
    <div
      className={`relative w-7 h-7 rounded-full border-2 border-white shadow-sm text-[10px] font-semibold flex items-center justify-center ${color}`}
      title={viewer.userEmail}
    >
      {initials}
    </div>
  );
}

export default PresenceAvatars;
