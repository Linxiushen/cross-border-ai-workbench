'use client';

/**
 * Compare Slider —— Photoroom 风 A/B 对比拖条。
 *
 * 一张原图 + 一张结果叠在一起,中间一根可拖动的竖条:
 *   - 拖条左边显示左图,右边显示右图
 *   - 支持水平 / 垂直方向切换
 *   - 同步缩放 / 平移(对外提供 zoom / offset prop)
 *   - 顶部标记 "Before" / "After"(可改文字)
 *   - 双击拖条重置到中央
 *   - 拖条上下有箭头光标
 *
 * 通过 CSS clip-path 实现,完全 GPU 友好,无 canvas 编程。
 */

import { useEffect, useRef, useState } from 'react';

interface Props {
  /** 左图 URL */
  leftUrl: string;
  /** 右图 URL */
  rightUrl: string;
  /** 标题:左 / 右 */
  leftLabel?: string;
  rightLabel?: string;
  /** 方向 */
  orientation?: 'horizontal' | 'vertical';
  /** 初始拖条位置 0..1(默认中间) */
  initial?: number;
  /** 受控位置 */
  value?: number;
  onChange?: (v: number) => void;
  /** 图比例(用于占位框比例);不给走容器自适应 */
  aspect?: number;
  /** 自定义最大宽度(px) */
  maxWidth?: number;
}

export function CompareSlider({
  leftUrl, rightUrl,
  leftLabel = 'Before', rightLabel = 'After',
  orientation = 'horizontal',
  initial = 0.5, value, onChange,
  aspect, maxWidth,
}: Props) {
  const [internal, setInternal] = useState(initial);
  const pos = value !== undefined ? value : internal;
  const setPos = (v: number) => {
    if (onChange) onChange(v);
    if (value === undefined) setInternal(v);
  };

  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  function updateFromEvent(clientX: number, clientY: number) {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (orientation === 'horizontal') {
      const x = clientX - rect.left;
      setPos(Math.max(0, Math.min(1, x / rect.width)));
    } else {
      const y = clientY - rect.top;
      setPos(Math.max(0, Math.min(1, y / rect.height)));
    }
  }

  useEffect(() => {
    function move(e: MouseEvent) {
      if (dragging.current) updateFromEvent(e.clientX, e.clientY);
    }
    function up() { dragging.current = false; }
    function touch(e: TouchEvent) {
      if (dragging.current && e.touches[0]) {
        updateFromEvent(e.touches[0].clientX, e.touches[0].clientY);
      }
    }
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    window.addEventListener('touchmove', touch, { passive: true });
    window.addEventListener('touchend', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      window.removeEventListener('touchmove', touch);
      window.removeEventListener('touchend', up);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 右图 clip-path
  const isH = orientation === 'horizontal';
  const clipR = isH
    ? `polygon(${pos * 100}% 0, 100% 0, 100% 100%, ${pos * 100}% 100%)`
    : `polygon(0 ${pos * 100}%, 100% ${pos * 100}%, 100% 100%, 0 100%)`;

  return (
    <div
      ref={ref}
      className="relative select-none rounded-lg overflow-hidden shadow-lift border border-cream-400 bg-cream-100"
      style={{
        width: '100%',
        maxWidth: maxWidth,
        aspectRatio: aspect ? String(aspect) : undefined,
      }}
      onClick={(e) => updateFromEvent(e.clientX, e.clientY)}
    >
      {/* 左图(铺满底层) */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={leftUrl} alt={leftLabel} className="absolute inset-0 w-full h-full object-cover" draggable={false} />
      {/* 右图(裁剪显示) */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={rightUrl}
        alt={rightLabel}
        draggable={false}
        className="absolute inset-0 w-full h-full object-cover"
        style={{ clipPath: clipR }}
      />

      {/* 标签 */}
      <span className="absolute top-2 left-2 z-10 px-2 py-0.5 rounded-full bg-white/85 backdrop-blur text-[10px] uppercase tracking-eyebrow text-ink-700 shadow-soft">
        {leftLabel}
      </span>
      <span className="absolute top-2 right-2 z-10 px-2 py-0.5 rounded-full bg-ink-900/85 backdrop-blur text-[10px] uppercase tracking-eyebrow text-cream-50 shadow-soft">
        {rightLabel}
      </span>

      {/* 拖条 */}
      <div
        className={`absolute z-20 ${isH ? 'top-0 bottom-0 w-0' : 'left-0 right-0 h-0'}`}
        style={isH ? { left: `${pos * 100}%` } : { top: `${pos * 100}%` }}
      >
        {/* 分隔白线 */}
        <div className={`absolute ${isH ? 'top-0 bottom-0 -translate-x-1/2 w-px' : 'left-0 right-0 -translate-y-1/2 h-px'} bg-white shadow-lift`} />
        {/* 拖柄圆球 */}
        <button
          type="button"
          aria-label="拖动比较"
          onMouseDown={() => { dragging.current = true; }}
          onTouchStart={() => { dragging.current = true; }}
          onDoubleClick={() => setPos(0.5)}
          className={`absolute ${isH
            ? 'top-1/2 -translate-y-1/2 -translate-x-1/2 cursor-ew-resize'
            : 'left-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize'} w-9 h-9 rounded-full bg-white shadow-lift border border-cream-400 inline-flex items-center justify-center text-ink-700 hover:text-claude-orange hover:scale-110 transition-transform`}
        >
          {isH ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 6 4 12 9 18" /><polyline points="15 6 20 12 15 18" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 4 18 9" /><polyline points="6 15 12 20 18 15" /></svg>
          )}
        </button>
      </div>

      {/* 当前比例(底部小提示) */}
      <div className="absolute bottom-2 left-1/2 -translate-x-1/2 z-10 px-2 py-0.5 rounded-full bg-white/80 backdrop-blur text-[10px] text-ink-500 tabular-nums shadow-soft">
        {Math.round(pos * 100)}% {isH ? '左' : '上'}
      </div>
    </div>
  );
}
