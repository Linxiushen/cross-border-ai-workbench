/**
 * Blend modes —— 27 种 Photoshop 标准混合模式 + 每种的视觉描述、CSS 映射、组合公式。
 *
 * 用途:
 *   - 图层 panel 显示混合下拉列表
 *   - 用 CSS `mix-blend-mode` 在浏览器实时合成(无需手动像素操作)
 *   - 留有 raster 合成钩子,以后导出位图时也能在像素级走这套公式
 */

import type { BlendMode } from './types';

export interface BlendModeMeta {
  /** 我们用的内部 id */
  id: BlendMode;
  /** 中文名 */
  zh: string;
  /** 英文名(给设计师看) */
  en: string;
  /** 视觉效果一句话 */
  hint: string;
  /** 浏览器原生 CSS mix-blend-mode 是否有等价值(若无,需要走 raster 合成兜底) */
  css: string | null;
  /** 在分组下拉的归类(Photoshop 风格分组) */
  group: 'normal' | 'darken' | 'lighten' | 'contrast' | 'comparative' | 'composite';
}

export const BLEND_MODES: BlendModeMeta[] = [
  // — Normal group —
  { id: 'normal',       zh: '正常',     en: 'Normal',       hint: '直接叠加,不混合',                          css: 'normal',         group: 'normal' },
  { id: 'dissolve',     zh: '溶解',     en: 'Dissolve',     hint: '按 alpha 随机像素混入,粒子感',              css: null,             group: 'normal' },

  // — Darken group —
  { id: 'darken',       zh: '变暗',     en: 'Darken',       hint: '每通道取较暗值,只保留更暗的细节',          css: 'darken',         group: 'darken' },
  { id: 'multiply',     zh: '正片叠底', en: 'Multiply',     hint: '相乘 → 总体压暗,白色不变,常用于阴影',     css: 'multiply',       group: 'darken' },
  { id: 'color-burn',   zh: '颜色加深', en: 'Color Burn',   hint: '提升对比同时压暗,深色变更深',              css: 'color-burn',     group: 'darken' },
  { id: 'linear-burn',  zh: '线性加深', en: 'Linear Burn',  hint: '相加 -255 → 黑场拉到极限',                  css: null,             group: 'darken' },
  { id: 'darker-color', zh: '深色',     en: 'Darker Color', hint: '比较合成亮度,取暗者整通道',                 css: null,             group: 'darken' },

  // — Lighten group —
  { id: 'lighten',       zh: '变亮',       en: 'Lighten',       hint: '每通道取较亮值,只保留更亮的部分',  css: 'lighten',     group: 'lighten' },
  { id: 'screen',        zh: '滤色',       en: 'Screen',        hint: '"反相相乘再反相" → 总体提亮,黑色不变',  css: 'screen',  group: 'lighten' },
  { id: 'color-dodge',   zh: '颜色减淡',   en: 'Color Dodge',   hint: '高光强提亮,常用于霓虹 / 光效',          css: 'color-dodge', group: 'lighten' },
  { id: 'linear-dodge',  zh: '线性减淡',   en: 'Linear Dodge',  hint: '通道相加,达到 255 即纯白',              css: null,           group: 'lighten' },
  { id: 'lighter-color', zh: '浅色',       en: 'Lighter Color', hint: '比较合成亮度,取亮者整通道',              css: null,           group: 'lighten' },

  // — Contrast group —
  { id: 'overlay',       zh: '叠加',       en: 'Overlay',      hint: '基色 < 50% 用 multiply,否则 screen',     css: 'overlay',      group: 'contrast' },
  { id: 'soft-light',    zh: '柔光',       en: 'Soft Light',   hint: '柔和提亮/压暗,人像调色常用',              css: 'soft-light',   group: 'contrast' },
  { id: 'hard-light',    zh: '强光',       en: 'Hard Light',   hint: '类似 overlay,但以 blend 为参考',          css: 'hard-light',   group: 'contrast' },
  { id: 'vivid-light',   zh: '亮光',       en: 'Vivid Light',  hint: 'color-burn / color-dodge 组合,强对比',    css: null,            group: 'contrast' },
  { id: 'linear-light',  zh: '线性光',     en: 'Linear Light', hint: 'linear-burn / dodge 组合,极端对比',       css: null,            group: 'contrast' },
  { id: 'pin-light',     zh: '点光',       en: 'Pin Light',    hint: '基于 blend 选 lighten / darken,锐利边界', css: null,            group: 'contrast' },
  { id: 'hard-mix',      zh: '实色混合',   en: 'Hard Mix',     hint: '通道阈值化,通常只产 8 种颜色',             css: null,            group: 'contrast' },

  // — Comparative group —
  { id: 'difference',    zh: '差值',       en: 'Difference',   hint: '|a - b|,相同色变黑,用于对齐',           css: 'difference',     group: 'comparative' },
  { id: 'exclusion',     zh: '排除',       en: 'Exclusion',    hint: '与 difference 类似但对比更柔',           css: 'exclusion',      group: 'comparative' },
  { id: 'subtract',      zh: '减去',       en: 'Subtract',     hint: 'a - b,饱和到 0',                          css: null,             group: 'comparative' },
  { id: 'divide',        zh: '划分',       en: 'Divide',       hint: '通道相除 → 极端高光',                     css: null,             group: 'comparative' },

  // — Composite group —
  { id: 'hue',           zh: '色相',       en: 'Hue',          hint: '取 blend 的色相,base 的饱和/亮度',         css: 'hue',            group: 'composite' },
  { id: 'saturation',    zh: '饱和度',     en: 'Saturation',   hint: '取 blend 的饱和度,其它来自 base',         css: 'saturation',     group: 'composite' },
  { id: 'color',         zh: '颜色',       en: 'Color',        hint: '取 blend 的色相 + 饱和度,base 的亮度',     css: 'color',          group: 'composite' },
  { id: 'luminosity',    zh: '明度',       en: 'Luminosity',   hint: '取 blend 的亮度,base 的色相/饱和',         css: 'luminosity',     group: 'composite' },
];

export const BLEND_BY_ID: Map<BlendMode, BlendModeMeta> = new Map(BLEND_MODES.map((b) => [b.id, b]));

/** 给 React style 用:转成 CSS mix-blend-mode 字符串,不支持就回退 normal */
export function toCssBlend(mode: BlendMode): string {
  return BLEND_BY_ID.get(mode)?.css ?? 'normal';
}

/** 分组显示(下拉里给视觉分割线用) */
export const BLEND_GROUPS: Array<{ key: BlendModeMeta['group']; label: string; items: BlendModeMeta[] }> = [
  { key: 'normal',       label: '正常',   items: BLEND_MODES.filter((b) => b.group === 'normal') },
  { key: 'darken',       label: '加深',   items: BLEND_MODES.filter((b) => b.group === 'darken') },
  { key: 'lighten',      label: '减淡',   items: BLEND_MODES.filter((b) => b.group === 'lighten') },
  { key: 'contrast',     label: '对比',   items: BLEND_MODES.filter((b) => b.group === 'contrast') },
  { key: 'comparative',  label: '比较',   items: BLEND_MODES.filter((b) => b.group === 'comparative') },
  { key: 'composite',    label: '合成',   items: BLEND_MODES.filter((b) => b.group === 'composite') },
];

/**
 * 像素级合成公式 —— 给 worker / 导出位图用,而不是 UI 实时合成。
 * 输入 / 输出都是 0..255 的字节值。
 *
 * 注意:这些公式是单通道版本,RGB 三通道独立应用。
 */
type Px = (base: number, blend: number) => number;

const px = {
  normal:        (_b, s) => s,
  multiply:      (b, s) => (b * s) / 255,
  screen:        (b, s) => 255 - ((255 - b) * (255 - s)) / 255,
  darken:        (b, s) => Math.min(b, s),
  lighten:       (b, s) => Math.max(b, s),
  difference:    (b, s) => Math.abs(b - s),
  exclusion:     (b, s) => b + s - (2 * b * s) / 255,
  subtract:      (b, s) => Math.max(0, b - s),
  divide:        (b, s) => Math.min(255, (b * 255) / Math.max(1, s)),
  linearBurn:    (b, s) => Math.max(0, b + s - 255),
  linearDodge:   (b, s) => Math.min(255, b + s),
  colorBurn:     (b, s) => s === 0 ? 0 : Math.max(0, 255 - ((255 - b) * 255) / s),
  colorDodge:    (b, s) => s === 255 ? 255 : Math.min(255, (b * 255) / (255 - s)),
  overlay:       (b, s) => b < 128 ? (2 * b * s) / 255 : 255 - (2 * (255 - b) * (255 - s)) / 255,
  hardLight:     (b, s) => s < 128 ? (2 * b * s) / 255 : 255 - (2 * (255 - b) * (255 - s)) / 255,
  softLight:     (b, s) => {
    const sN = s / 255;
    const bN = b / 255;
    if (sN < 0.5) return Math.round(255 * (bN - (1 - 2 * sN) * bN * (1 - bN)));
    const d = bN <= 0.25 ? ((16 * bN - 12) * bN + 4) * bN : Math.sqrt(bN);
    return Math.round(255 * (bN + (2 * sN - 1) * (d - bN)));
  },
} as const satisfies Record<string, Px>;

/** 应用单通道混合(以查表方式给最常用的几种;其它走 normal) */
export function applyPixel(mode: BlendMode, base: number, blend: number): number {
  const map: Partial<Record<BlendMode, Px>> = {
    normal:         px.normal,
    multiply:       px.multiply,
    screen:         px.screen,
    darken:         px.darken,
    lighten:        px.lighten,
    difference:     px.difference,
    exclusion:      px.exclusion,
    subtract:       px.subtract,
    divide:         px.divide,
    'linear-burn':  px.linearBurn,
    'linear-dodge': px.linearDodge,
    'color-burn':   px.colorBurn,
    'color-dodge':  px.colorDodge,
    overlay:        px.overlay,
    'hard-light':   px.hardLight,
    'soft-light':   px.softLight,
  };
  const fn = map[mode] ?? px.normal;
  return Math.round(Math.max(0, Math.min(255, fn(base, blend))));
}

/** 给某混合 + opacity 算出最终通道:正常情况下 alpha 线性插值即可 */
export function compositePixel(mode: BlendMode, base: number, blend: number, opacity: number): number {
  const v = applyPixel(mode, base, blend);
  return Math.round(base + (v - base) * opacity);
}

/** 给一个 ImageData 走单像素混合(慢,只在导出 / 测试时用) */
export function blendImageData(
  baseRgba: Uint8ClampedArray,
  blendRgba: Uint8ClampedArray,
  mode: BlendMode,
  opacity: number,
): Uint8ClampedArray {
  if (baseRgba.length !== blendRgba.length) throw new Error('blend size mismatch');
  const out = new Uint8ClampedArray(baseRgba.length);
  for (let i = 0; i < baseRgba.length; i += 4) {
    out[i + 0] = compositePixel(mode, baseRgba[i + 0], blendRgba[i + 0], opacity);
    out[i + 1] = compositePixel(mode, baseRgba[i + 1], blendRgba[i + 1], opacity);
    out[i + 2] = compositePixel(mode, baseRgba[i + 2], blendRgba[i + 2], opacity);
    // alpha 总是取较大值(避免镂空)
    out[i + 3] = Math.max(baseRgba[i + 3], Math.round(blendRgba[i + 3] * opacity));
  }
  return out;
}
