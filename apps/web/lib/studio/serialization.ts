/**
 * Studio 工程序列化 —— 把 CanvasState + history 存成 JSON / 从 JSON 还原。
 *
 * 用途:
 *   - 用户「保存工程」→ 写 localStorage 或下载 .neptune.json
 *   - 用户「打开工程」→ 还原 layers / 视口 / 工具配置
 *   - 后续接 OSS / S3 持久化时直接复用这套
 *
 * 版本:
 *   - 用 schemaVersion 字段做兼容;旧版本走 migrate 流程
 */

import type { CanvasState, Layer } from './types';
import { createEmptyState, DEFAULT_TOOL_CONFIG } from './types';

export const CURRENT_SCHEMA_VERSION = 2;

export interface StudioProject {
  schemaVersion: number;
  /** 工程名(用户起的) */
  name: string;
  /** 创建时间 */
  createdAt: number;
  /** 最后修改时间 */
  updatedAt: number;
  /** 应用版本(出错时辅助诊断) */
  appVersion?: string;
  canvas: CanvasState;
  /** 简短说明 */
  description?: string;
  /** 可选缩略图(data URL) */
  thumbDataUrl?: string;
}

/** 把当前画布打包成 project,带元数据 */
export function pack(canvas: CanvasState, opts: { name?: string; description?: string; thumbDataUrl?: string } = {}): StudioProject {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    name: opts.name ?? '未命名工程',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    appVersion: 'neptune-studio/0.1',
    canvas,
    description: opts.description,
    thumbDataUrl: opts.thumbDataUrl,
  };
}

/** 序列化为字符串 */
export function toJson(project: StudioProject): string {
  return JSON.stringify(project, null, 2);
}

/** 反序列化 —— 包含校验 + 版本迁移 */
export function fromJson(json: string): { ok: true; project: StudioProject } | { ok: false; error: string } {
  let raw: any;
  try {
    raw = JSON.parse(json);
  } catch (e: any) {
    return { ok: false, error: `JSON 解析失败: ${e.message ?? e}` };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'JSON 顶层不是对象' };
  const version = Number(raw.schemaVersion ?? 1);
  if (!Number.isFinite(version) || version <= 0) {
    return { ok: false, error: '无法识别的 schemaVersion' };
  }
  // 迁移
  const migrated = migrate(raw, version);
  if (!migrated.canvas) return { ok: false, error: '工程缺少 canvas 字段' };
  // 基本字段校验
  const c: CanvasState = migrated.canvas;
  if (!Array.isArray(c.layers)) return { ok: false, error: 'canvas.layers 不是数组' };
  if (!c.viewport || typeof c.viewport.zoom !== 'number') return { ok: false, error: 'canvas.viewport 非法' };
  return { ok: true, project: migrated };
}

/** 把所有已知版本一路升到 CURRENT_SCHEMA_VERSION */
function migrate(raw: any, fromVersion: number): StudioProject {
  let v = fromVersion;
  let p: any = raw;
  while (v < CURRENT_SCHEMA_VERSION) {
    p = MIGRATIONS[v]?.(p) ?? p;
    v++;
  }
  // 兜底字段
  p.schemaVersion = CURRENT_SCHEMA_VERSION;
  p.createdAt = p.createdAt ?? Date.now();
  p.updatedAt = Date.now();
  p.canvas = sanitizeCanvas(p.canvas);
  return p as StudioProject;
}

/** 版本迁移表 —— key 是来源版本,值是 v→v+1 升级函数 */
const MIGRATIONS: Record<number, (raw: any) => any> = {
  1: (raw) => {
    // v1 → v2:新增 toolConfig + background
    if (raw.canvas && !raw.canvas.toolConfig) {
      raw.canvas.toolConfig = DEFAULT_TOOL_CONFIG;
    }
    if (raw.canvas && !raw.canvas.background) {
      raw.canvas.background = '#FAFAF7';
    }
    return raw;
  },
};

/** 给 canvas 字段做防御性清洗:删未知 layer kind / 修空字段 */
function sanitizeCanvas(c: any): CanvasState {
  if (!c) return createEmptyState();
  const layers: Layer[] = Array.isArray(c.layers)
    ? c.layers.filter((l: any) => l && typeof l.id === 'string' && typeof l.kind === 'string').map(sanitizeLayer)
    : [];
  return {
    workspace: c.workspace ?? { w: 1024, h: 1024 },
    layers,
    selection: c.selection ?? { layerIds: [] },
    viewport: c.viewport ?? { pan: { x: 0, y: 0 }, zoom: 1, size: c.workspace ?? { w: 1024, h: 1024 } },
    activeTool: c.activeTool ?? 'move',
    toolConfig: c.toolConfig ?? DEFAULT_TOOL_CONFIG,
    background: c.background ?? '#FAFAF7',
  };
}

function sanitizeLayer(l: any): Layer {
  // 通用字段补齐
  return {
    id: l.id,
    kind: l.kind,
    name: l.name ?? l.kind,
    opacity: typeof l.opacity === 'number' ? Math.max(0, Math.min(1, l.opacity)) : 1,
    visible: l.visible !== false,
    locked: Boolean(l.locked),
    blendMode: l.blendMode ?? 'normal',
    bounds: l.bounds ?? { x: 0, y: 0, w: 100, h: 100 },
    transform: l.transform ?? { rotate: 0, scaleX: 1, scaleY: 1, anchor: { x: 0.5, y: 0.5 } },
    parentId: l.parentId ?? null,
    createdAt: l.createdAt ?? Date.now(),
    ...l, // 保留具体 kind 的字段(src/text/...)
  } as Layer;
}

// ─── localStorage 适配器 ───────────────────────────────────
const LS_KEY = 'neptune_studio_autosave_v2';
const LS_NAMED_PREFIX = 'neptune_studio_project_';

export function autosave(project: StudioProject): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LS_KEY, toJson(project));
  } catch (e) {
    // QuotaExceeded / privacy mode → 静默
    console.warn('[studio] autosave 失败:', e);
  }
}

export function readAutosave(): StudioProject | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return null;
  const r = fromJson(raw);
  return r.ok ? r.project : null;
}

export function clearAutosave(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(LS_KEY);
}

/** 命名工程存到 localStorage(键名 prefix_<slug>) */
export function saveNamedProject(name: string, project: StudioProject): void {
  if (typeof localStorage === 'undefined') return;
  const slug = name.trim().replace(/\s+/g, '_').slice(0, 64) || 'unnamed';
  localStorage.setItem(LS_NAMED_PREFIX + slug, toJson({ ...project, name, updatedAt: Date.now() }));
}

export function listNamedProjects(): Array<{ slug: string; name: string; updatedAt: number }> {
  if (typeof localStorage === 'undefined') return [];
  const out: Array<{ slug: string; name: string; updatedAt: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith(LS_NAMED_PREFIX)) continue;
    try {
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const r = fromJson(raw);
      if (r.ok) out.push({ slug: k.slice(LS_NAMED_PREFIX.length), name: r.project.name, updatedAt: r.project.updatedAt });
    } catch { /* skip */ }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadNamedProject(slug: string): StudioProject | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(LS_NAMED_PREFIX + slug);
  if (!raw) return null;
  const r = fromJson(raw);
  return r.ok ? r.project : null;
}

export function deleteNamedProject(slug: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(LS_NAMED_PREFIX + slug);
}

// ─── 下载 / 上传(浏览器原生 file API) ───────────────────────
/** 触发浏览器下载 project.json */
export function downloadProject(project: StudioProject, filename?: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([toJson(project)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename ?? `${project.name.replace(/[^\w-]+/g, '_')}.neptune.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

/** 让用户选 .json 文件,parse 后回调 */
export function pickProjectFile(onLoaded: (r: ReturnType<typeof fromJson>) => void): void {
  if (typeof document === 'undefined') return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,.neptune.json,application/json';
  input.onchange = () => {
    const f = input.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      onLoaded(fromJson(String(reader.result ?? '')));
    };
    reader.readAsText(f);
  };
  input.click();
}
