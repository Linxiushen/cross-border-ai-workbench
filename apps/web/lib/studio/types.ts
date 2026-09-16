/**
 * Studio 子系统的共享类型定义。
 *
 * 这是整套画布系统(图层 / 历史 / 视口 / 工具 / 蒙版 / 比较)赖以建立的基础。
 * 任何模块改类型先来这里改,避免散点污染。
 *
 * 设计原则:
 *   - 状态全部 immutable(reducer 友好)
 *   - id 全部 string(便于 React key 与跨进程持久化)
 *   - 数值用 number(不用 BigInt/Decimal,坐标精度 px 级足够)
 *   - blend mode 用枚举 union(完整 27 种 Photoshop 集)
 */

// ─── 基础几何 ─────────────────────────────────────────────────
export interface Vec2 {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}
export interface BBox {
  x: number; // 左上 x
  y: number; // 左上 y
  w: number;
  h: number;
}
/** 旋转(弧度)+ 缩放(独立 x/y)+ 倾斜(可选,弧度) */
export interface Transform {
  rotate: number;
  scaleX: number;
  scaleY: number;
  skewX?: number;
  skewY?: number;
  /** 锚点(0-1,默认 0.5/0.5 = 中心) */
  anchor?: Vec2;
}

// ─── 颜色 ────────────────────────────────────────────────────
export interface RGB { r: number; g: number; b: number }
export interface RGBA extends RGB { a: number }
export interface HSL { h: number; s: number; l: number }
export interface HSV { h: number; s: number; v: number }
export type ColorHex = string;

// ─── 图层 ────────────────────────────────────────────────────
/** 图层类型 —— 当前画布支持的种类 */
export type LayerKind =
  | 'image'   // 普通栅格图像图层(原图 / 生成结果)
  | 'mask'    // 蒙版图层(笔刷绘制,用于 inpaint)
  | 'text'    // 文本图层(标题/水印)
  | 'shape'   // 矢量形状(矩形/椭圆/路径)
  | 'group';  // 编组容器(子 layer 集合)

/** 27 种 Photoshop 标准混合模式 */
export type BlendMode =
  | 'normal' | 'dissolve'
  | 'darken' | 'multiply' | 'color-burn' | 'linear-burn' | 'darker-color'
  | 'lighten' | 'screen' | 'color-dodge' | 'linear-dodge' | 'lighter-color'
  | 'overlay' | 'soft-light' | 'hard-light' | 'vivid-light' | 'linear-light' | 'pin-light' | 'hard-mix'
  | 'difference' | 'exclusion' | 'subtract' | 'divide'
  | 'hue' | 'saturation' | 'color' | 'luminosity';

/** 共有字段 */
interface LayerBase {
  id: string;
  kind: LayerKind;
  name: string;
  /** 0..1 不透明度 */
  opacity: number;
  /** 可见 */
  visible: boolean;
  /** 锁定(防误操作) */
  locked: boolean;
  /** 混合模式 */
  blendMode: BlendMode;
  /** 边框包围盒(变换前) */
  bounds: BBox;
  /** 变换 */
  transform: Transform;
  /** 父图层组 id;顶层为 null */
  parentId: string | null;
  /** 创建时间(用于排序/审计) */
  createdAt: number;
  /** 自定义元数据(被工具/插件使用) */
  meta?: Record<string, unknown>;
}

export interface ImageLayer extends LayerBase {
  kind: 'image';
  /** 图像 URL(CDN / blob / data) */
  src: string;
  /** mimeType,用于区分图 / 视频 */
  mimeType: string;
  /** 原始资源像素尺寸 */
  natural: Size;
  /** 是否为生成结果(决定 UI 标记) */
  generated?: boolean;
  /** 关联的 job id */
  jobId?: string;
}

export interface MaskLayer extends LayerBase {
  kind: 'mask';
  /** 黑白 alpha 蒙版,作为 data URL(用于发送给 inpaint API) */
  maskDataUrl: string;
  /** 蒙版作用的目标图层 id */
  targetLayerId: string;
}

export interface TextLayer extends LayerBase {
  kind: 'text';
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: ColorHex;
  align: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
}

export interface ShapeLayer extends LayerBase {
  kind: 'shape';
  shape: 'rect' | 'ellipse' | 'line' | 'path';
  fill: ColorHex | null;
  stroke: ColorHex | null;
  strokeWidth: number;
  /** path 数据(SVG d 属性);其余形状用 bounds */
  pathData?: string;
  cornerRadius?: number;
}

export interface GroupLayer extends LayerBase {
  kind: 'group';
  /** 折叠状态(UI 用) */
  collapsed: boolean;
}

export type Layer = ImageLayer | MaskLayer | TextLayer | ShapeLayer | GroupLayer;

// ─── 视口 ────────────────────────────────────────────────────
export interface Viewport {
  /** 画布中心相对于屏幕的偏移(px) */
  pan: Vec2;
  /** 缩放比例,1 = 100% */
  zoom: number;
  /** 画布工作区尺寸 */
  size: Size;
}

// ─── 历史 ────────────────────────────────────────────────────
export type CommandKind =
  | 'add_layer' | 'remove_layer' | 'update_layer' | 'reorder_layers'
  | 'select' | 'transform'
  | 'set_opacity' | 'set_blend' | 'set_visibility' | 'set_locked' | 'rename'
  | 'mask_paint' | 'mask_clear'
  | 'set_viewport';

export interface Command {
  kind: CommandKind;
  /** 应用前的状态 patch(用于 undo) */
  before: any;
  /** 应用后的状态 patch */
  after: any;
  /** 是否可以与下一条同 kind 命令合并(连续滑块/笔刷) */
  coalescible?: boolean;
  /** 时间戳 */
  ts: number;
  /** 给 UI 显示用 */
  label: string;
}

// ─── 工具 ────────────────────────────────────────────────────
export type ToolName =
  | 'move'      // 选择 / 移动
  | 'marquee'   // 矩形选区
  | 'lasso'     // 自由选区
  | 'brush'     // 笔刷(蒙版)
  | 'eraser'    // 橡皮(擦蒙版)
  | 'text'      // 文本
  | 'shape'     // 形状
  | 'pan'       // 抓手平移
  | 'eyedropper'; // 拾色

export interface ToolConfig {
  brush: { size: number; hardness: number; opacity: number; color: ColorHex };
  eraser: { size: number; hardness: number; opacity: number };
  text: { font: string; size: number; weight: number; color: ColorHex; align: 'left' | 'center' | 'right' };
  shape: { shape: 'rect' | 'ellipse' | 'line'; fill: ColorHex | null; stroke: ColorHex | null; strokeWidth: number };
}

// ─── 选区 ────────────────────────────────────────────────────
export type Selection = {
  /** 选中的图层 id 集合 */
  layerIds: string[];
  /** 屏幕坐标空间内的marquee 选区(若有) */
  marquee?: BBox;
};

// ─── 资产库 ──────────────────────────────────────────────────
export interface Asset {
  id: string;
  /** 用户起的名字 */
  name: string;
  cdnUrl: string;
  thumbUrl?: string;
  mimeType: string;
  size: Size;
  bytes: number;
  /** 来源:upload / generated / preset */
  origin: 'upload' | 'generated' | 'preset';
  /** 标签(用户/系统打的) */
  tags?: string[];
  createdAt: number;
}

// ─── 风格预设(给生成参数预设) ────────────────────────────────
export interface StylePreset {
  id: string;
  name: string;
  category: 'product' | 'model' | 'lifestyle' | 'editorial';
  thumbUrl?: string;
  prompt: string;
  /** 应用此预设时建议绑定的 featureCode */
  recommendedFeature?: string;
}

// ─── 全局画布状态 ────────────────────────────────────────────
export interface CanvasState {
  /** 工作区尺寸(可被 setViewport 改) */
  workspace: Size;
  /** 图层(顶层在数组末尾;视觉上从下到上对应数组下到上) */
  layers: Layer[];
  /** 当前选区 */
  selection: Selection;
  /** 视口 */
  viewport: Viewport;
  /** 当前工具 */
  activeTool: ToolName;
  /** 工具配置 */
  toolConfig: ToolConfig;
  /** 主背景色(在所有图层之下) */
  background: ColorHex;
}

// ─── 默认值 ─────────────────────────────────────────────────
export const DEFAULT_TOOL_CONFIG: ToolConfig = {
  brush: { size: 30, hardness: 0.8, opacity: 1, color: '#FFFFFF' },
  eraser: { size: 30, hardness: 0.6, opacity: 1 },
  text: { font: 'Source Serif Pro', size: 32, weight: 400, color: '#1F1E1D', align: 'left' },
  shape: { shape: 'rect', fill: '#CC785C', stroke: null, strokeWidth: 0 },
};

export const DEFAULT_TRANSFORM: Transform = {
  rotate: 0,
  scaleX: 1,
  scaleY: 1,
  anchor: { x: 0.5, y: 0.5 },
};

export function createEmptyState(workspace: Size = { w: 1024, h: 1024 }): CanvasState {
  return {
    workspace,
    layers: [],
    selection: { layerIds: [] },
    viewport: { pan: { x: 0, y: 0 }, zoom: 1, size: workspace },
    activeTool: 'move',
    toolConfig: DEFAULT_TOOL_CONFIG,
    background: '#FAFAF7',
  };
}

// ─── 类型守卫(在 reducer / UI 里频繁用到) ────────────────────
export function isImageLayer(l: Layer): l is ImageLayer { return l.kind === 'image'; }
export function isMaskLayer(l: Layer): l is MaskLayer { return l.kind === 'mask'; }
export function isTextLayer(l: Layer): l is TextLayer { return l.kind === 'text'; }
export function isShapeLayer(l: Layer): l is ShapeLayer { return l.kind === 'shape'; }
export function isGroupLayer(l: Layer): l is GroupLayer { return l.kind === 'group'; }
