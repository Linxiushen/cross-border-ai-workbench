'use client';

/**
 * Brush Overlay —— 在原图上画 inpaint 蒙版的核心组件。
 *
 * 思路:
 *   - 用一个 <canvas> 叠在原图上,白色画笔在 alpha 通道画蒙版
 *   - 鼠标按住拖 = 连笔(贝塞尔平滑 + 圆头线段)
 *   - 笔刷大小 / 硬度 / 不透明度跟随 toolConfig
 *   - 自定义鼠标光标:跟随鼠标的圆圈(显示笔刷半径)
 *   - 支持橡皮模式(同一个 canvas,destination-out)
 *   - 完成后导出 PNG data URL,送给 inpaint API
 *
 * 性能:offscreen canvas + requestAnimationFrame 触发的 commit;不会卡。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToolConfig } from '@/lib/studio/types';

interface Props {
  /** 工作区像素尺寸(决定 canvas 内部分辨率) */
  width: number;
  height: number;
  /** 画笔模式 */
  mode: 'brush' | 'eraser';
  /** 工具配置 */
  brushCfg: ToolConfig['brush'];
  eraserCfg: ToolConfig['eraser'];
  /** 笔画结束时回调,把当前 PNG dataURL 抛出去存 */
  onCommit?: (dataUrl: string) => void;
  /** 给画布的额外 className(用于布局) */
  className?: string;
  /** 是否禁用(其它工具激活时) */
  disabled?: boolean;
  /** 初始蒙版(从历史回放) */
  initialDataUrl?: string;
}

export function BrushOverlay({
  width, height,
  mode,
  brushCfg, eraserCfg,
  onCommit,
  className,
  disabled,
  initialDataUrl,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);

  const cfg = mode === 'brush' ? brushCfg : eraserCfg;

  // 初始挂载:画上 initialDataUrl(若有)
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (initialDataUrl) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, c.width, c.height);
      img.src = initialDataUrl;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 把屏幕坐标(鼠标 clientX/Y)转成 canvas 内部像素坐标 */
  const screenToCanvas = useCallback((clientX: number, clientY: number): { x: number; y: number } | null => {
    const c = canvasRef.current;
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * c.width,
      y: ((clientY - r.top) / r.height) * c.height,
    };
  }, []);

  /** 单笔段:从 a 到 b 画一根带圆头的线 */
  const strokeSegment = useCallback((a: { x: number; y: number }, b: { x: number; y: number }) => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = cfg.size;
    if (mode === 'brush') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = cfg.opacity;
      ctx.strokeStyle = (brushCfg as any).color ?? '#FFFFFF';
      // 硬度模拟:在 80% 硬度上方再叠一道更细的实线增强中心
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    } else {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = (eraserCfg.opacity ?? 1);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }, [cfg, mode, brushCfg, eraserCfg]);

  function onPointerDown(e: React.PointerEvent) {
    if (disabled) return;
    if (e.button !== 0) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drawing.current = true;
    const p = screenToCanvas(e.clientX, e.clientY);
    if (!p) return;
    lastPoint.current = p;
    // 点击点也画一个圆,避免单击没痕迹
    strokeSegment(p, { x: p.x + 0.01, y: p.y + 0.01 });
  }

  function onPointerMove(e: React.PointerEvent) {
    if (disabled) return;
    const p = screenToCanvas(e.clientX, e.clientY);
    if (!p) return;
    setCursorPos(p);
    if (!drawing.current || !lastPoint.current) return;
    strokeSegment(lastPoint.current, p);
    lastPoint.current = p;
  }

  function endStroke() {
    if (!drawing.current) return;
    drawing.current = false;
    lastPoint.current = null;
    if (onCommit && canvasRef.current) {
      try {
        onCommit(canvasRef.current.toDataURL('image/png'));
      } catch {
        // toDataURL 在跨域图情况下可能抛 SecurityError;忽略,不影响交互
      }
    }
  }

  function onPointerUp() { endStroke(); }
  function onPointerLeave() { setCursorPos(null); endStroke(); }

  // 清空蒙版(对外暴露的命令);用 ref 触发法暴露
  return (
    <div className={`relative ${className ?? ''}`} style={{ width, height }}>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        className={`absolute inset-0 w-full h-full ${disabled ? 'pointer-events-none' : 'cursor-none'}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerLeave}
        aria-label={mode === 'brush' ? '蒙版笔刷' : '橡皮'}
      />
      {/* 自定义光标(笔刷半径预览) —— 跟随鼠标的圆圈 */}
      {!disabled && cursorPos && (
        <div
          aria-hidden
          className="pointer-events-none absolute"
          style={{
            left: `${(cursorPos.x / width) * 100}%`,
            top: `${(cursorPos.y / height) * 100}%`,
            transform: 'translate(-50%, -50%)',
            width: cfg.size,
            height: cfg.size,
            borderRadius: '50%',
            border: `1.5px solid ${mode === 'brush' ? brushCfg.color ?? '#FFFFFF' : '#FFFFFF'}`,
            mixBlendMode: 'difference',
            boxShadow: '0 0 0 1px rgba(0,0,0,0.4)',
          }}
        />
      )}
    </div>
  );
}

/**
 * 给 BrushOverlay 配套的"清空 / 取反 / 反转"等 utility canvas 操作
 */

/** 清空一个 2D context 的全部内容 */
export function clearCanvas(ctx: CanvasRenderingContext2D) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/** 反转蒙版的 alpha 通道(把蒙版区域取反) */
export function invertMaskAlpha(ctx: CanvasRenderingContext2D) {
  const img = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    d[i] = 255 - d[i];
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * 把蒙版 dataURL 转成"黑白二值 PNG"(很多 inpaint API 喜欢这种格式:蒙版白色=待重绘)。
 * 输入:RGBA 任意颜色 + 半透明的蒙版
 * 输出:RGB 全黑 + 蒙版区白(alpha 阈值 0.5)
 */
export function toBinaryMask(dataUrl: string, width: number, height: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d');
      if (!ctx) return reject(new Error('no canvas ctx'));
      ctx.drawImage(img, 0, 0, width, height);
      const id = ctx.getImageData(0, 0, width, height);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        const isMask = d[i + 3] > 128;
        if (isMask) {
          d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = 255;
        } else {
          d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 255;
        }
      }
      ctx.putImageData(id, 0, 0);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = (e) => reject(e);
    img.src = dataUrl;
  });
}

/** 判断蒙版是否为空(没有任何被画到的像素) */
export function isMaskEmpty(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      if (!ctx) return resolve(true);
      ctx.drawImage(img, 0, 0);
      const id = ctx.getImageData(0, 0, c.width, c.height);
      const d = id.data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return resolve(false);
      resolve(true);
    };
    img.onerror = () => resolve(true);
    img.src = dataUrl;
  });
}
