/**
 * Viewport —— 画布平移 / 缩放数学。
 *
 * 设计:
 *   - viewport 维护 pan(屏幕像素偏移)和 zoom(无单位倍率)
 *   - 提供"以鼠标点为中心缩放"的函数:鼠标位置在屏幕和画布之间映射不变 → 不晕
 *   - 给 fit-to-content / fit-to-screen / center 一组方法
 *   - 边界:不强制裁,UI 自由决定是否 clamp。提供 clamp helper。
 */

import type { BBox, Size, Vec2, Viewport } from './types';
import { Box, V, clamp } from './geometry';

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 32;
/** 标准缩放步进(Figma / Photoshop 都用 1.25^n 这种几何级数) */
export const ZOOM_STEPS = [0.05, 0.1, 0.125, 0.167, 0.25, 0.333, 0.5, 0.667, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];

export function createViewport(workspace: Size): Viewport {
  return { pan: { x: 0, y: 0 }, zoom: 1, size: workspace };
}

export function clampZoom(z: number): number {
  return clamp(z, ZOOM_MIN, ZOOM_MAX);
}

/** 以"屏幕中点"为锚点重新缩放(等同 Figma 的 +/- 快捷键) */
export function zoomTo(vp: Viewport, nextZoom: number, screenCenter: Vec2): Viewport {
  const z = clampZoom(nextZoom);
  if (z === vp.zoom) return vp;
  // 锚点在画布坐标系下的位置保持不变
  // canvasPoint = (screen - pan) / zoom
  // pan' = screen - canvasPoint * zoom'
  const canvasAnchorX = (screenCenter.x - vp.pan.x) / vp.zoom;
  const canvasAnchorY = (screenCenter.y - vp.pan.y) / vp.zoom;
  return {
    ...vp,
    zoom: z,
    pan: {
      x: screenCenter.x - canvasAnchorX * z,
      y: screenCenter.y - canvasAnchorY * z,
    },
  };
}

/** 跳到下一档(向上/向下)缩放,鼠标位置为锚点 */
export function zoomStep(vp: Viewport, direction: 'in' | 'out', anchor: Vec2): Viewport {
  const idx = ZOOM_STEPS.findIndex((s) => s >= vp.zoom);
  const cur = idx < 0 ? ZOOM_STEPS.length - 1 : idx;
  const next = direction === 'in'
    ? ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, cur + 1)]
    : ZOOM_STEPS[Math.max(0, cur - 1)];
  return zoomTo(vp, next, anchor);
}

/** 滚轮缩放(连续) —— Figma 风:Ctrl+wheel 缩放;ratio 一般 1.05~1.15 */
export function zoomByWheel(vp: Viewport, deltaY: number, anchor: Vec2, sensitivity = 0.0015): Viewport {
  // deltaY > 0 是缩小,< 0 是放大
  const factor = Math.exp(-deltaY * sensitivity);
  return zoomTo(vp, vp.zoom * factor, anchor);
}

/** 平移(屏幕像素) */
export function panBy(vp: Viewport, delta: Vec2): Viewport {
  return { ...vp, pan: V.add(vp.pan, delta) };
}

/** 直接设 pan(用于程序化定位) */
export function setPan(vp: Viewport, pan: Vec2): Viewport {
  return { ...vp, pan };
}

/** 把指定画布 box 居中到屏幕 viewport(屏幕 size 必须给) */
export function centerOn(vp: Viewport, canvasBox: BBox, screenSize: Size): Viewport {
  const center = Box.center(canvasBox);
  return {
    ...vp,
    pan: {
      x: screenSize.w / 2 - center.x * vp.zoom,
      y: screenSize.h / 2 - center.y * vp.zoom,
    },
  };
}

/** Fit-to-content:把 canvasBox 缩到刚好塞进 screenSize(带 padding) */
export function fitToContent(vp: Viewport, canvasBox: BBox, screenSize: Size, padding = 40): Viewport {
  if (canvasBox.w === 0 || canvasBox.h === 0) return vp;
  const availW = Math.max(1, screenSize.w - padding * 2);
  const availH = Math.max(1, screenSize.h - padding * 2);
  const z = clampZoom(Math.min(availW / canvasBox.w, availH / canvasBox.h));
  const center = Box.center(canvasBox);
  return {
    ...vp,
    zoom: z,
    pan: {
      x: screenSize.w / 2 - center.x * z,
      y: screenSize.h / 2 - center.y * z,
    },
  };
}

/** Fit-to-screen:zoom=1,把 workspace 置中 */
export function fitToScreen(vp: Viewport, screenSize: Size): Viewport {
  return centerOn({ ...vp, zoom: 1 }, { x: 0, y: 0, w: vp.size.w, h: vp.size.h }, screenSize);
}

/** Zoom 100% 但保持中心点 */
export function zoom100(vp: Viewport, screenCenter: Vec2): Viewport {
  return zoomTo(vp, 1, screenCenter);
}

/** 把屏幕坐标映射成画布坐标 */
export function fromScreen(vp: Viewport, screen: Vec2): Vec2 {
  return {
    x: (screen.x - vp.pan.x) / vp.zoom,
    y: (screen.y - vp.pan.y) / vp.zoom,
  };
}
/** 反向 */
export function toScreen(vp: Viewport, canvas: Vec2): Vec2 {
  return {
    x: canvas.x * vp.zoom + vp.pan.x,
    y: canvas.y * vp.zoom + vp.pan.y,
  };
}

/**
 * 给屏幕鼠标增量(deltaScreen)转成画布增量(deltaCanvas)。
 * 这是"拖东西移动"的常用换算:鼠标在屏幕跑了 10px,zoom=2 时画布里的物体应该跑 5px。
 */
export function deltaScreenToCanvas(vp: Viewport, deltaScreen: Vec2): Vec2 {
  return { x: deltaScreen.x / vp.zoom, y: deltaScreen.y / vp.zoom };
}

/** 给定屏幕 size,求当前可视的画布 box(用于 culling) */
export function visibleCanvasBox(vp: Viewport, screenSize: Size): BBox {
  const tl = fromScreen(vp, { x: 0, y: 0 });
  const br = fromScreen(vp, { x: screenSize.w, y: screenSize.h });
  return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y };
}

/** 限制 pan 不让画布完全离屏(给 UX 友好的边界) */
export function clampPan(vp: Viewport, screenSize: Size, slack = 200): Viewport {
  // 画布在屏幕上的边界
  const left = vp.pan.x;
  const top = vp.pan.y;
  const right = vp.pan.x + vp.size.w * vp.zoom;
  const bottom = vp.pan.y + vp.size.h * vp.zoom;
  let nx = vp.pan.x;
  let ny = vp.pan.y;
  // 不允许画布右边低于 screenLeft - slack(完全左拽出去)
  if (right < slack) nx += slack - right;
  // 不允许画布左边超过 screenRight + slack
  if (left > screenSize.w - slack) nx -= left - (screenSize.w - slack);
  if (bottom < slack) ny += slack - bottom;
  if (top > screenSize.h - slack) ny -= top - (screenSize.h - slack);
  return { ...vp, pan: { x: nx, y: ny } };
}

/** 显示用百分比(整数) */
export function zoomPercent(vp: Viewport): number {
  return Math.round(vp.zoom * 100);
}

/** 给 viewport 找一个合理的"100% 但视野内"的初始 zoom(workspace 比 screen 大时降到 fit) */
export function autoInitialZoom(workspace: Size, screen: Size, padding = 60): number {
  if (workspace.w + padding * 2 <= screen.w && workspace.h + padding * 2 <= screen.h) return 1;
  return clampZoom(Math.min((screen.w - padding * 2) / workspace.w, (screen.h - padding * 2) / workspace.h));
}

/** 双击-fit:第一次 fit-to-content,第二次回 100%,循环 */
export function dblClickFit(vp: Viewport, canvasBox: BBox, screenSize: Size): Viewport {
  const fit = fitToContent(vp, canvasBox, screenSize);
  // 如果当前已经接近 fit,就回 100%
  if (Math.abs(vp.zoom - fit.zoom) < 0.02) {
    return zoom100(vp, { x: screenSize.w / 2, y: screenSize.h / 2 });
  }
  return fit;
}
