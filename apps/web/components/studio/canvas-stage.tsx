'use client';

/**
 * Canvas Stage —— 画布主舞台。负责:
 *   - 大背景(点阵或棋盘)
 *   - 视口 pan / zoom 处理(wheel 缩放、空格+drag 平移、middle-click 平移)
 *   - 工作区(workspace)纸面渲染(白色矩形,带阴影)
 *   - 顶部接收外部能力卡 drop(委托给 props.onDropFeature)
 *   - 把 children 绝对定位在工作区内,跟随 pan/zoom
 *
 * 用法:
 *   <CanvasStage workspace={ws} viewport={vp} onViewport={setVp} onDropFeature={...}>
 *     <LayerImage ... />
 *     <BrushOverlay ... />
 *     <SelectionOverlay ... />
 *   </CanvasStage>
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Size, Viewport } from '@/lib/studio/types';
import {
  zoomByWheel, panBy, fitToScreen, zoomTo, fromScreen,
} from '@/lib/studio/viewport';
import { useTransientToolKey } from '@/lib/studio/keyboard';

interface Props {
  workspace: Size;
  viewport: Viewport;
  onViewport: (v: Viewport) => void;
  children?: React.ReactNode;
  /** 拖一个能力到画布(从左侧 rail 拖) */
  onDropFeature?: (featureCode: string) => void;
  /** 拖一张资产文件到画布 */
  onDropAsset?: (assetId: string) => void;
  /** 拖外部文件(图)到画布 */
  onDropFiles?: (files: FileList) => void;
  /** 是否显示棋盘格(替代点阵)用来突出透明区域 */
  checker?: boolean;
  /** 是否禁用 pan/zoom(切换到某些工具时可禁) */
  disabled?: boolean;
  /** 点击空白区域(在工作区外 / 没击中图层)的回调 */
  onPaneClick?: () => void;
}

export function CanvasStage({
  workspace,
  viewport,
  onViewport,
  children,
  onDropFeature,
  onDropAsset,
  onDropFiles,
  checker,
  disabled,
  onPaneClick,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<Size>({ w: 0, h: 0 });
  const [dropHot, setDropHot] = useState(false);
  const [justApplied, setJustApplied] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const panRef = useRef<{ start: { x: number; y: number }; orig: { x: number; y: number } } | null>(null);

  // ── 监听 stage 容器尺寸(用于 fit-to-screen / 自动初始 zoom)
  useEffect(() => {
    if (!stageRef.current) return;
    const el = stageRef.current;
    const update = () => {
      const r = el.getBoundingClientRect();
      setStageSize({ w: r.width, h: r.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── 空格临时平移
  useTransientToolKey(
    ' ',
    useCallback(() => setSpaceHeld(true), []),
    useCallback(() => setSpaceHeld(false), []),
  );

  // ── 滚轮缩放(Ctrl/Cmd + wheel)或两指捏合
  function onWheel(e: React.WheelEvent) {
    if (disabled) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const r = stageRef.current!.getBoundingClientRect();
      const anchor = { x: e.clientX - r.left, y: e.clientY - r.top };
      onViewport(zoomByWheel(viewport, e.deltaY, anchor));
    } else {
      // 普通滚轮 = 平移
      e.preventDefault();
      onViewport(panBy(viewport, { x: -e.deltaX, y: -e.deltaY }));
    }
  }

  // ── 鼠标按下平移(中键 / 空格+左键)
  function onPointerDown(e: React.PointerEvent) {
    if (disabled) return;
    const isMiddle = e.button === 1;
    const isSpaceDrag = spaceHeld && e.button === 0;
    if (isMiddle || isSpaceDrag) {
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      panRef.current = { start: { x: e.clientX, y: e.clientY }, orig: viewport.pan };
      e.preventDefault();
    } else if (e.target === e.currentTarget && onPaneClick) {
      // 击中空白
      onPaneClick();
    }
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!panRef.current) return;
    onViewport({
      ...viewport,
      pan: {
        x: panRef.current.orig.x + (e.clientX - panRef.current.start.x),
        y: panRef.current.orig.y + (e.clientY - panRef.current.start.y),
      },
    });
  }
  function onPointerUp() {
    panRef.current = null;
  }

  // ── 双击 fit-to-screen
  function onDoubleClick() {
    if (disabled) return;
    onViewport(fitToScreen(viewport, stageSize));
  }

  // ── HTML5 drop: 能力卡 / 资产 / 文件
  function onDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dropHot) setDropHot(true);
  }
  function onDragLeave(e: React.DragEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      setDropHot(false);
    }
  }
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDropHot(false);
    // 文件优先
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onDropFiles?.(e.dataTransfer.files);
      flashApplied();
      return;
    }
    const featureCode = e.dataTransfer.getData('application/x-neptune-feature');
    if (featureCode && onDropFeature) {
      onDropFeature(featureCode);
      flashApplied();
      return;
    }
    const assetId = e.dataTransfer.getData('application/x-neptune-asset');
    if (assetId && onDropAsset) {
      onDropAsset(assetId);
      flashApplied();
      return;
    }
    const text = e.dataTransfer.getData('text/plain');
    if (text && onDropFeature) {
      onDropFeature(text);
      flashApplied();
    }
  }
  function flashApplied() {
    setJustApplied(true);
    setTimeout(() => setJustApplied(false), 700);
  }

  // ── 工作区(纸面)屏幕坐标 + 尺寸
  const paperLeft = viewport.pan.x;
  const paperTop = viewport.pan.y;
  const paperW = workspace.w * viewport.zoom;
  const paperH = workspace.h * viewport.zoom;

  return (
    <div
      ref={stageRef}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`relative flex-1 overflow-hidden select-none ${
        spaceHeld || panRef.current ? 'cursor-grabbing' : 'cursor-default'
      } transition-shadow duration-200 ${
        dropHot ? 'ring-4 ring-inset ring-claude-orange/40' :
        justApplied ? 'ring-2 ring-inset ring-claude-orange/60' : ''
      }`}
      style={{
        backgroundImage: checker
          ? `linear-gradient(45deg, var(--canvas-grid) 25%, transparent 25%),
             linear-gradient(-45deg, var(--canvas-grid) 25%, transparent 25%),
             linear-gradient(45deg, transparent 75%, var(--canvas-grid) 75%),
             linear-gradient(-45deg, transparent 75%, var(--canvas-grid) 75%)`
          : 'radial-gradient(circle, var(--canvas-grid) 1px, transparent 1px)',
        backgroundSize: checker ? '24px 24px' : '18px 18px',
        backgroundPosition: checker ? '0 0, 0 12px, 12px -12px, -12px 0' : '0 0',
        backgroundColor: 'var(--canvas-bg)',
      }}
    >
      {/* Drop 蒙层提示 */}
      {dropHot && (
        <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-xl bg-claude-orange text-white text-sm font-medium shadow-lift inline-flex items-center gap-2">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <line x1="12" y1="5" x2="12" y2="19" />
              <polyline points="19 12 12 19 5 12" />
            </svg>
            释放鼠标以应用
          </div>
        </div>
      )}

      {/* 工作区纸面(白色矩形) */}
      <div
        className="absolute bg-[#ffffff] shadow-card rounded-sm"
        style={{
          left: paperLeft,
          top: paperTop,
          width: paperW,
          height: paperH,
        }}
      >
        {/* 工作区内容(图层 / 蒙版 / 选择框) —— children 自由摆放 */}
        <div className="absolute inset-0" style={{ transform: `scale(${viewport.zoom})`, transformOrigin: '0 0', width: workspace.w, height: workspace.h }}>
          {children}
        </div>
      </div>

      {/* 视图状态角标 */}
      <div className="absolute bottom-2 left-2 z-20 inline-flex items-center gap-1 text-[10px] text-ink-500 bg-white/85 backdrop-blur px-2 py-1 rounded-md shadow-soft tabular-nums select-none">
        <span>{workspace.w}×{workspace.h}</span>
        <span className="text-ink-300">·</span>
        <span>{Math.round(viewport.zoom * 100)}%</span>
        {spaceHeld && <><span className="text-ink-300">·</span><span className="text-claude-orange">PAN</span></>}
      </div>
    </div>
  );
}
