/**
 * 颜色工具 —— HEX / RGB / HSL / HSV 转换 + 色板 + 对比度 + 调色板生成。
 *
 * 在拾色器 / 笔刷颜色 / 主题预设 / blend 测试上下文中用到。所有函数 pure,无依赖。
 */

import type { RGB, RGBA, HSL, HSV, ColorHex } from './types';

// ─── HEX <-> RGB ─────────────────────────────────────────────
/** "#RRGGBB" / "#RGB" / "RRGGBB" → RGB。无效返回黑色(避免 throw 引发渲染中断) */
export function hexToRgb(hex: string): RGB {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/** "#RRGGBBAA" / "#RGBA" → RGBA */
export function hexToRgba(hex: string): RGBA {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 4) h = h.split('').map((c) => c + c).join('');
  if (h.length === 6) h += 'FF';
  if (!/^[0-9a-fA-F]{8}$/.test(h)) return { r: 0, g: 0, b: 0, a: 1 };
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
    a: parseInt(h.slice(6, 8), 16) / 255,
  };
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

export function rgbToHex(rgb: RGB): ColorHex {
  const r = clampByte(rgb.r).toString(16).padStart(2, '0');
  const g = clampByte(rgb.g).toString(16).padStart(2, '0');
  const b = clampByte(rgb.b).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`.toUpperCase();
}

export function rgbaToHex(rgba: RGBA): ColorHex {
  const base = rgbToHex(rgba);
  const a = clampByte(rgba.a * 255).toString(16).padStart(2, '0');
  return (base + a).toUpperCase();
}

// ─── RGB <-> HSL ─────────────────────────────────────────────
export function rgbToHsl(rgb: RGB): HSL {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  return { h: h * 360, s: s * 100, l: l * 100 };
}

export function hslToRgb(hsl: HSL): RGB {
  const h = (hsl.h % 360) / 360;
  const s = hsl.s / 100;
  const l = hsl.l / 100;
  let r: number;
  let g: number;
  let b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hueToRgb(p, q, h + 1 / 3);
    g = hueToRgb(p, q, h);
    b = hueToRgb(p, q, h - 1 / 3);
  }
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
}
function hueToRgb(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

// ─── RGB <-> HSV ─────────────────────────────────────────────
export function rgbToHsv(rgb: RGB): HSV {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max;
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (max !== min) {
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  return { h: h * 360, s: s * 100, v: v * 100 };
}

export function hsvToRgb(hsv: HSV): RGB {
  const h = (hsv.h % 360) / 360;
  const s = hsv.s / 100;
  const v = hsv.v / 100;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r = 0; let g = 0; let b = 0;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
}

// ─── 调整 ────────────────────────────────────────────────────
export function adjustHue(hex: ColorHex, deltaDeg: number): ColorHex {
  const hsl = rgbToHsl(hexToRgb(hex));
  hsl.h = (hsl.h + deltaDeg + 360) % 360;
  return rgbToHex(hslToRgb(hsl));
}
export function adjustSaturation(hex: ColorHex, delta: number): ColorHex {
  const hsl = rgbToHsl(hexToRgb(hex));
  hsl.s = Math.max(0, Math.min(100, hsl.s + delta));
  return rgbToHex(hslToRgb(hsl));
}
export function adjustLightness(hex: ColorHex, delta: number): ColorHex {
  const hsl = rgbToHsl(hexToRgb(hex));
  hsl.l = Math.max(0, Math.min(100, hsl.l + delta));
  return rgbToHex(hslToRgb(hsl));
}
export function lighten(hex: ColorHex, percent: number): ColorHex { return adjustLightness(hex, percent); }
export function darken(hex: ColorHex, percent: number): ColorHex { return adjustLightness(hex, -percent); }

// ─── 对比度(WCAG) ──────────────────────────────────────────
function srgbChannel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
export function relativeLuminance(rgb: RGB): number {
  return 0.2126 * srgbChannel(rgb.r) + 0.7152 * srgbChannel(rgb.g) + 0.0722 * srgbChannel(rgb.b);
}
/** WCAG 对比度 1..21 */
export function contrastRatio(a: ColorHex, b: ColorHex): number {
  const la = relativeLuminance(hexToRgb(a));
  const lb = relativeLuminance(hexToRgb(b));
  const [lo, hi] = la < lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}
/** WCAG AA(普通文本 4.5,大字 3.0)/ AAA(7.0/4.5) 判定 */
export function meetsWcag(fg: ColorHex, bg: ColorHex, level: 'AA' | 'AAA' = 'AA', large = false): boolean {
  const r = contrastRatio(fg, bg);
  if (level === 'AA') return r >= (large ? 3 : 4.5);
  return r >= (large ? 4.5 : 7);
}

// ─── 调色板生成 ──────────────────────────────────────────────
/** 给定基色,生成色相相邻的 N 个色板(用作 brand variants) */
export function generateAnalogous(base: ColorHex, count = 5, spreadDeg = 24): ColorHex[] {
  const hsl = rgbToHsl(hexToRgb(base));
  const half = (count - 1) / 2;
  const out: ColorHex[] = [];
  for (let i = 0; i < count; i++) {
    const dh = (i - half) * spreadDeg;
    out.push(rgbToHex(hslToRgb({ h: (hsl.h + dh + 360) % 360, s: hsl.s, l: hsl.l })));
  }
  return out;
}
/** 互补色 */
export function complementary(base: ColorHex): ColorHex {
  return adjustHue(base, 180);
}
/** Triad: 三等分色环 */
export function triad(base: ColorHex): [ColorHex, ColorHex, ColorHex] {
  return [base, adjustHue(base, 120), adjustHue(base, 240)];
}
/** Tetrad: 四等分色环 */
export function tetrad(base: ColorHex): [ColorHex, ColorHex, ColorHex, ColorHex] {
  return [base, adjustHue(base, 90), adjustHue(base, 180), adjustHue(base, 270)];
}
/** Monochrome:固定色相,L 阶梯 */
export function monochrome(base: ColorHex, count = 5): ColorHex[] {
  const hsl = rgbToHsl(hexToRgb(base));
  const step = 70 / (count + 1);
  const out: ColorHex[] = [];
  for (let i = 1; i <= count; i++) {
    out.push(rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l: 15 + step * i })));
  }
  return out;
}

// ─── 混合 / 插值 ─────────────────────────────────────────────
/** 在 HSL 空间内插值两色(更视觉感) */
export function mixColors(a: ColorHex, b: ColorHex, t: number): ColorHex {
  const ha = rgbToHsl(hexToRgb(a));
  const hb = rgbToHsl(hexToRgb(b));
  return rgbToHex(hslToRgb({
    h: lerpHue(ha.h, hb.h, t),
    s: lerpNum(ha.s, hb.s, t),
    l: lerpNum(ha.l, hb.l, t),
  }));
}
function lerpNum(a: number, b: number, t: number): number { return a + (b - a) * t; }
function lerpHue(a: number, b: number, t: number): number {
  // 沿最短路径(避免穿越 0°)
  let diff = b - a;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return (a + diff * t + 360) % 360;
}

// ─── 文字优先色:在背景上自动选黑或白前景 ──────────────────────
export function autoForeground(bg: ColorHex): ColorHex {
  return contrastRatio('#1F1E1D', bg) >= contrastRatio('#FAF9F5', bg) ? '#1F1E1D' : '#FAF9F5';
}

// ─── 品牌色板 ────────────────────────────────────────────────
export const BRAND_PALETTE = {
  cream:   { 50: '#FDFCF8', 100: '#FAF9F5', 200: '#F5F2EA', 300: '#EDE9DF', 400: '#E5E0D5', 500: '#D6CFBF' },
  ink:     { 100: '#E8E5E0', 200: '#D4CFC8', 300: '#A8A39C', 400: '#8A857F', 500: '#6B6862', 600: '#544F49', 700: '#3D3935', 800: '#2A2724', 900: '#1F1E1D' },
  claude:  { 50: '#FDF6F2', 100: '#FBE7DC', 200: '#F5C7B0', 300: '#EEAB8C', 400: '#E08F6E', 500: '#CC785C', 600: '#B5532F', 700: '#9C4527' },
};

/** 笔刷常用色 8 swatch:黑白 + 6 brand-aligned */
export const BRUSH_SWATCHES: ColorHex[] = [
  '#FFFFFF', '#1F1E1D',
  '#CC785C', '#0d9488', '#2563eb', '#7c3aed', '#d97706', '#dc2626',
];

/** 解析 "rgba(r,g,b,a)" / "rgb(r,g,b)" 文本到 RGBA(配 Tailwind 变量等) */
export function parseCssColor(input: string): RGBA | null {
  const m1 = input.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (m1) {
    return {
      r: parseInt(m1[1], 10),
      g: parseInt(m1[2], 10),
      b: parseInt(m1[3], 10),
      a: m1[4] !== undefined ? parseFloat(m1[4]) : 1,
    };
  }
  if (input.startsWith('#')) return hexToRgba(input);
  return null;
}

export function rgbaToCss(c: RGBA): string {
  return `rgba(${clampByte(c.r)},${clampByte(c.g)},${clampByte(c.b)},${Math.max(0, Math.min(1, c.a))})`;
}
