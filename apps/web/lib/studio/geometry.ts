/**
 * 几何 utility —— Vec2 / BBox / Transform 数学。
 *
 * 不依赖任何 UI / React;纯数学,便于在 reducer 和 worker 复用。
 * 性能:所有函数避免内部创建临时对象(在热路径上很重要),返回值都是新对象但只有一次分配。
 */

import type { Vec2, BBox, Size, Transform } from './types';

// ─── Vec2 ────────────────────────────────────────────────────
export const V = {
  of: (x: number, y: number): Vec2 => ({ x, y }),
  zero: (): Vec2 => ({ x: 0, y: 0 }),
  add: (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y }),
  sub: (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y }),
  mul: (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s }),
  div: (a: Vec2, s: number): Vec2 => ({ x: a.x / s, y: a.y / s }),
  neg: (a: Vec2): Vec2 => ({ x: -a.x, y: -a.y }),
  len: (a: Vec2): number => Math.hypot(a.x, a.y),
  lenSq: (a: Vec2): number => a.x * a.x + a.y * a.y,
  normalize: (a: Vec2): Vec2 => {
    const l = Math.hypot(a.x, a.y) || 1;
    return { x: a.x / l, y: a.y / l };
  },
  dist: (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y),
  dot: (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y,
  cross: (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x,
  lerp: (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
  rotate: (a: Vec2, angle: number, around: Vec2 = { x: 0, y: 0 }): Vec2 => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const dx = a.x - around.x;
    const dy = a.y - around.y;
    return {
      x: around.x + dx * cos - dy * sin,
      y: around.y + dx * sin + dy * cos,
    };
  },
  equals: (a: Vec2, b: Vec2, eps = 1e-6): boolean =>
    Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps,
  clone: (a: Vec2): Vec2 => ({ x: a.x, y: a.y }),
  round: (a: Vec2): Vec2 => ({ x: Math.round(a.x), y: Math.round(a.y) }),
  floor: (a: Vec2): Vec2 => ({ x: Math.floor(a.x), y: Math.floor(a.y) }),
  ceil: (a: Vec2): Vec2 => ({ x: Math.ceil(a.x), y: Math.ceil(a.y) }),
  clamp: (a: Vec2, min: Vec2, max: Vec2): Vec2 => ({
    x: Math.max(min.x, Math.min(max.x, a.x)),
    y: Math.max(min.y, Math.min(max.y, a.y)),
  }),
  min: (a: Vec2, b: Vec2): Vec2 => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }),
  max: (a: Vec2, b: Vec2): Vec2 => ({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) }),
};

// ─── BBox ────────────────────────────────────────────────────
export const Box = {
  of: (x: number, y: number, w: number, h: number): BBox => ({ x, y, w, h }),
  zero: (): BBox => ({ x: 0, y: 0, w: 0, h: 0 }),
  fromPoints: (a: Vec2, b: Vec2): BBox => {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  },
  fromCenter: (center: Vec2, size: Size): BBox => ({
    x: center.x - size.w / 2,
    y: center.y - size.h / 2,
    w: size.w,
    h: size.h,
  }),
  center: (b: BBox): Vec2 => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }),
  topLeft: (b: BBox): Vec2 => ({ x: b.x, y: b.y }),
  topRight: (b: BBox): Vec2 => ({ x: b.x + b.w, y: b.y }),
  bottomLeft: (b: BBox): Vec2 => ({ x: b.x, y: b.y + b.h }),
  bottomRight: (b: BBox): Vec2 => ({ x: b.x + b.w, y: b.y + b.h }),
  corners: (b: BBox): [Vec2, Vec2, Vec2, Vec2] => [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
  ],
  area: (b: BBox): number => b.w * b.h,
  containsPoint: (b: BBox, p: Vec2): boolean =>
    p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h,
  containsBox: (outer: BBox, inner: BBox): boolean =>
    inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h,
  intersects: (a: BBox, b: BBox): boolean =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y,
  /** 两个 box 的相交区域;不相交返回 null */
  intersection: (a: BBox, b: BBox): BBox | null => {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);
    if (x1 >= x2 || y1 >= y2) return null;
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  },
  /** 包含所有 box 的最小 box;空数组返回 null */
  union: (boxes: BBox[]): BBox | null => {
    if (boxes.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of boxes) {
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  },
  /** 整数化(避免 half-pixel rendering) */
  round: (b: BBox): BBox => ({
    x: Math.round(b.x),
    y: Math.round(b.y),
    w: Math.round(b.w),
    h: Math.round(b.h),
  }),
  /** 等比扩张(正数外扩,负数内收) */
  inflate: (b: BBox, amount: number): BBox => ({
    x: b.x - amount,
    y: b.y - amount,
    w: b.w + amount * 2,
    h: b.h + amount * 2,
  }),
  /** 按比例缩放(以左上角为原点) */
  scale: (b: BBox, s: number): BBox => ({
    x: b.x * s,
    y: b.y * s,
    w: b.w * s,
    h: b.h * s,
  }),
  /** 按比例缩放(以中心为原点) */
  scaleAroundCenter: (b: BBox, s: number): BBox => {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const w = b.w * s;
    const h = b.h * s;
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  },
  translate: (b: BBox, delta: Vec2): BBox => ({
    x: b.x + delta.x,
    y: b.y + delta.y,
    w: b.w,
    h: b.h,
  }),
  /** 给 size 做 aspect-fit 进 box,返回居中后的子 box */
  aspectFit: (container: BBox, size: Size): BBox => {
    if (size.w === 0 || size.h === 0) return container;
    const r = Math.min(container.w / size.w, container.h / size.h);
    const w = size.w * r;
    const h = size.h * r;
    return {
      x: container.x + (container.w - w) / 2,
      y: container.y + (container.h - h) / 2,
      w,
      h,
    };
  },
  /** aspect-fill 进 box,会溢出 */
  aspectFill: (container: BBox, size: Size): BBox => {
    if (size.w === 0 || size.h === 0) return container;
    const r = Math.max(container.w / size.w, container.h / size.h);
    const w = size.w * r;
    const h = size.h * r;
    return {
      x: container.x + (container.w - w) / 2,
      y: container.y + (container.h - h) / 2,
      w,
      h,
    };
  },
  equals: (a: BBox, b: BBox, eps = 1e-6): boolean =>
    Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps &&
    Math.abs(a.w - b.w) < eps && Math.abs(a.h - b.h) < eps,
};

// ─── 变换矩阵(3x3,以 6 元数组 [a,b,c,d,e,f] 存) ─────────────────
// 矩阵布局对应 SVG/Canvas transform:
//   [ a c e ]
//   [ b d f ]
//   [ 0 0 1 ]
// 即 x' = a·x + c·y + e
//    y' = b·x + d·y + f
export type Mat2x3 = [number, number, number, number, number, number];

export const M = {
  identity: (): Mat2x3 => [1, 0, 0, 1, 0, 0],
  translate: (tx: number, ty: number): Mat2x3 => [1, 0, 0, 1, tx, ty],
  scale: (sx: number, sy: number): Mat2x3 => [sx, 0, 0, sy, 0, 0],
  rotate: (rad: number): Mat2x3 => {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return [c, s, -s, c, 0, 0];
  },
  /** A * B(先 A 后 B 的左乘叠加;等价于"对一个被 B 变换过的点再作 A 变换") */
  multiply: (a: Mat2x3, b: Mat2x3): Mat2x3 => [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ],
  /** 应用到点 */
  apply: (m: Mat2x3, p: Vec2): Vec2 => ({
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  }),
  /** 求逆(2D affine 总可逆,除非 det=0) */
  invert: (m: Mat2x3): Mat2x3 => {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-10) {
      // 退化:返回 identity 而不是 NaN
      return [1, 0, 0, 1, 0, 0];
    }
    const inv = 1 / det;
    return [
      m[3] * inv,
      -m[1] * inv,
      -m[2] * inv,
      m[0] * inv,
      (m[2] * m[5] - m[3] * m[4]) * inv,
      (m[1] * m[4] - m[0] * m[5]) * inv,
    ];
  },
  /** 从 Transform 结构生成矩阵(包含锚点) */
  fromTransform: (t: Transform, bounds: BBox): Mat2x3 => {
    const ax = bounds.x + bounds.w * (t.anchor?.x ?? 0.5);
    const ay = bounds.y + bounds.h * (t.anchor?.y ?? 0.5);
    // T(-anchor) → S → R → T(anchor)
    let m = M.translate(-ax, -ay);
    m = M.multiply(M.scale(t.scaleX, t.scaleY), m);
    m = M.multiply(M.rotate(t.rotate), m);
    m = M.multiply(M.translate(ax, ay), m);
    return m;
  },
  /** 把矩阵转成 CSS 字符串(用于 React style.transform) */
  toCss: (m: Mat2x3): string => `matrix(${m[0]},${m[1]},${m[2]},${m[3]},${m[4]},${m[5]})`,
};

// ─── Hit testing ────────────────────────────────────────────
/** 屏幕点是否在变换后的 box 内 */
export function hitTestTransformedBox(box: BBox, transform: Transform, screenPoint: Vec2): boolean {
  const m = M.fromTransform(transform, box);
  const inv = M.invert(m);
  const local = M.apply(inv, screenPoint);
  return Box.containsPoint(box, local);
}

/** 屏幕坐标 → 画布坐标(给定 viewport pan/zoom) */
export function screenToCanvas(screen: Vec2, pan: Vec2, zoom: number, canvasOrigin: Vec2 = { x: 0, y: 0 }): Vec2 {
  return {
    x: (screen.x - canvasOrigin.x - pan.x) / zoom,
    y: (screen.y - canvasOrigin.y - pan.y) / zoom,
  };
}
/** 画布坐标 → 屏幕坐标 */
export function canvasToScreen(canvas: Vec2, pan: Vec2, zoom: number, canvasOrigin: Vec2 = { x: 0, y: 0 }): Vec2 {
  return {
    x: canvas.x * zoom + pan.x + canvasOrigin.x,
    y: canvas.y * zoom + pan.y + canvasOrigin.y,
  };
}

// ─── 通用 ────────────────────────────────────────────────────
export const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export const degToRad = (d: number): number => (d * Math.PI) / 180;
export const radToDeg = (r: number): number => (r * 180) / Math.PI;

/** 归一化角度到 [-π, π] */
export function normalizeAngle(rad: number): number {
  let r = rad % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/** 两点之间的角度(rad) */
export function angleBetween(a: Vec2, b: Vec2): number {
  return Math.atan2(b.y - a.y, b.x - a.x);
}

/** 把一个 size 等比限制到 maxW/maxH 范围内,返回新 size */
export function fitSize(size: Size, max: Size): Size {
  if (size.w <= max.w && size.h <= max.h) return { ...size };
  const r = Math.min(max.w / size.w, max.h / size.h);
  return { w: Math.round(size.w * r), h: Math.round(size.h * r) };
}

/** 等比 cover(填满 max,可能溢出) */
export function coverSize(size: Size, max: Size): Size {
  const r = Math.max(max.w / size.w, max.h / size.h);
  return { w: Math.round(size.w * r), h: Math.round(size.h * r) };
}
