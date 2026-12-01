'use client';

/**
 * Studio 顶部工具栏 —— 工具上下文选项 + 全局快捷动作。
 *
 * 左侧:跟随 activeTool 切换的"工具选项"(笔刷大小 / 蒙版不透明度 / 文本字号 等)
 * 右侧:全局操作(撤销 / 重做 / 缩放 / 适应屏幕 / 100% / 保存 / 导出)
 *
 * 设计参考:Photoshop 的 Tool Options 横条 + Figma 顶栏。
 */

import type { ToolName, ToolConfig } from '@/lib/studio/types';
import { shortcutLabel } from '@/lib/studio/keyboard';

interface Props {
  activeTool: ToolName;
  toolConfig: ToolConfig;
  onToolConfig: (patch: Partial<ToolConfig>) => void;
  zoom: number;
  onZoom: (next: number) => void;
  onFit: () => void;
  onZoom100: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave?: () => void;
  onExport?: () => void;
  saving?: boolean;
}

export function TopToolbar({
  activeTool, toolConfig, onToolConfig,
  zoom, onZoom, onFit, onZoom100,
  canUndo, canRedo, onUndo, onRedo,
  onSave, onExport, saving,
}: Props) {
  return (
    <div className="h-11 flex items-center justify-between px-3 border-b border-cream-400/60 bg-cream-100/80 backdrop-blur-sm shrink-0 gap-2 text-xs">
      {/* 左:工具上下文选项 */}
      <div className="flex items-center gap-3 min-w-0 flex-1 overflow-x-auto">
        {activeTool === 'brush' && <BrushOptions cfg={toolConfig.brush} onChange={(p) => onToolConfig({ brush: { ...toolConfig.brush, ...p } })} />}
        {activeTool === 'eraser' && <EraserOptions cfg={toolConfig.eraser} onChange={(p) => onToolConfig({ eraser: { ...toolConfig.eraser, ...p } })} />}
        {activeTool === 'text' && <TextOptions cfg={toolConfig.text} onChange={(p) => onToolConfig({ text: { ...toolConfig.text, ...p } })} />}
        {activeTool === 'shape' && <ShapeOptions cfg={toolConfig.shape} onChange={(p) => onToolConfig({ shape: { ...toolConfig.shape, ...p } })} />}
        {(activeTool === 'move' || activeTool === 'marquee' || activeTool === 'pan' || activeTool === 'eyedropper' || activeTool === 'lasso') && (
          <div className="text-ink-400 text-[11px] px-1">{toolHint(activeTool)}</div>
        )}
      </div>

      {/* 右:全局动作 */}
      <div className="flex items-center gap-1 shrink-0">
        {/* undo/redo */}
        <button
          onClick={onUndo}
          disabled={!canUndo}
          title={`撤销 (${shortcutLabel('undo')})`}
          className="w-7 h-7 rounded-md inline-flex items-center justify-center text-ink-600 hover:text-ink-900 hover:bg-cream-200/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          aria-label="撤销"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7 L9 7 L9 13 M9 7 L17 7 a4 4 0 0 1 0 8 L11 15" /></svg>
        </button>
        <button
          onClick={onRedo}
          disabled={!canRedo}
          title={`重做 (${shortcutLabel('redo')})`}
          className="w-7 h-7 rounded-md inline-flex items-center justify-center text-ink-600 hover:text-ink-900 hover:bg-cream-200/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          aria-label="重做"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 7 L15 7 L15 13 M15 7 L7 7 a4 4 0 0 0 0 8 L13 15" /></svg>
        </button>

        <div className="h-5 w-px bg-cream-400 mx-1" />

        {/* zoom 控制 */}
        <button onClick={() => onZoom(zoom * 0.8)} title="缩小" className="w-7 h-7 rounded-md text-ink-600 hover:bg-cream-200/60 transition-colors inline-flex items-center justify-center" aria-label="缩小">−</button>
        <button onClick={onZoom100} title="100%" className="px-2 h-7 rounded-md text-ink-700 hover:bg-cream-200/60 transition-colors inline-flex items-center justify-center text-[11px] tabular-nums min-w-[44px]">
          {Math.round(zoom * 100)}%
        </button>
        <button onClick={() => onZoom(zoom * 1.25)} title="放大" className="w-7 h-7 rounded-md text-ink-600 hover:bg-cream-200/60 transition-colors inline-flex items-center justify-center" aria-label="放大">+</button>
        <button onClick={onFit} title={`适应屏幕 (${shortcutLabel('fit_screen')})`} className="w-7 h-7 rounded-md text-ink-500 hover:text-ink-900 hover:bg-cream-200/60 transition-colors inline-flex items-center justify-center" aria-label="适应屏幕">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9 L4 4 L9 4 M20 9 L20 4 L15 4 M4 15 L4 20 L9 20 M20 15 L20 20 L15 20" /></svg>
        </button>

        <div className="h-5 w-px bg-cream-400 mx-1" />

        {onSave && (
          <button onClick={onSave} disabled={saving} className="px-2.5 h-7 rounded-md text-ink-700 hover:bg-cream-200/60 disabled:opacity-50 transition-colors text-[11px] inline-flex items-center gap-1">
            {saving ? '保存中…' : '保存'}
          </button>
        )}
        {onExport && (
          <button onClick={onExport} className="px-2.5 h-7 rounded-md bg-ink-900 text-cream-50 hover:bg-ink-800 transition-colors text-[11px] inline-flex items-center gap-1">
            导出
          </button>
        )}
      </div>
    </div>
  );
}

function toolHint(t: ToolName): string {
  switch (t) {
    case 'move': return '点击选中图层 · 拖动平移 · Shift 加选';
    case 'marquee': return '画一个矩形选区 · 用于局部 inpaint';
    case 'lasso': return '按住拖动画自由选区';
    case 'pan': return '空格键临时切换 · 按住拖动平移画布';
    case 'eyedropper': return '点画布吸色';
    default: return '';
  }
}

// ── 工具子选项 ─────────────────────────────────────────────
function NumField({ label, value, onChange, min, max, step = 1, unit, w = 72 }: {
  label: string; value: number; onChange: (v: number) => void;
  min?: number; max?: number; step?: number; unit?: string; w?: number;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600">
      <span>{label}</span>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value) || 0)}
        style={{ width: w }}
        className="px-2 py-1 rounded border border-cream-400 bg-white text-ink-900 text-[11px] tabular-nums focus:outline-none focus:border-claude-500"
      />
      {unit && <span className="text-ink-400 text-[10px]">{unit}</span>}
    </label>
  );
}

function ColorSwatch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600">
      <span>色</span>
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-7 h-6 rounded border border-cream-400 cursor-pointer bg-white"
      />
    </label>
  );
}

function BrushOptions({ cfg, onChange }: { cfg: ToolConfig['brush']; onChange: (p: Partial<ToolConfig['brush']>) => void }) {
  return (
    <>
      <NumField label="大小" value={cfg.size} onChange={(v) => onChange({ size: Math.max(1, Math.min(400, v)) })} min={1} max={400} unit="px" />
      <NumField label="硬度" value={Math.round(cfg.hardness * 100)} onChange={(v) => onChange({ hardness: Math.max(0, Math.min(100, v)) / 100 })} min={0} max={100} unit="%" />
      <NumField label="透明" value={Math.round(cfg.opacity * 100)} onChange={(v) => onChange({ opacity: Math.max(0, Math.min(100, v)) / 100 })} min={0} max={100} unit="%" />
      <ColorSwatch value={cfg.color} onChange={(v) => onChange({ color: v })} />
    </>
  );
}

function EraserOptions({ cfg, onChange }: { cfg: ToolConfig['eraser']; onChange: (p: Partial<ToolConfig['eraser']>) => void }) {
  return (
    <>
      <NumField label="大小" value={cfg.size} onChange={(v) => onChange({ size: Math.max(1, Math.min(400, v)) })} min={1} max={400} unit="px" />
      <NumField label="硬度" value={Math.round(cfg.hardness * 100)} onChange={(v) => onChange({ hardness: Math.max(0, Math.min(100, v)) / 100 })} min={0} max={100} unit="%" />
      <NumField label="透明" value={Math.round(cfg.opacity * 100)} onChange={(v) => onChange({ opacity: Math.max(0, Math.min(100, v)) / 100 })} min={0} max={100} unit="%" />
    </>
  );
}

function TextOptions({ cfg, onChange }: { cfg: ToolConfig['text']; onChange: (p: Partial<ToolConfig['text']>) => void }) {
  return (
    <>
      <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600">
        <span>字体</span>
        <select
          value={cfg.font}
          onChange={(e) => onChange({ font: e.target.value })}
          className="px-2 py-1 rounded border border-cream-400 bg-white text-ink-900 text-[11px]"
        >
          <option value="Source Serif Pro">Serif</option>
          <option value="ui-sans-serif, system-ui">Sans</option>
          <option value="ui-monospace, monospace">Mono</option>
        </select>
      </label>
      <NumField label="字号" value={cfg.size} onChange={(v) => onChange({ size: Math.max(8, Math.min(400, v)) })} min={8} max={400} unit="px" />
      <NumField label="字重" value={cfg.weight} onChange={(v) => onChange({ weight: Math.max(100, Math.min(900, v)) })} min={100} max={900} step={100} />
      <ColorSwatch value={cfg.color} onChange={(v) => onChange({ color: v })} />
      <div className="inline-flex items-center gap-0.5 rounded border border-cream-400 bg-white p-0.5">
        {(['left', 'center', 'right'] as const).map((a) => (
          <button
            key={a}
            onClick={() => onChange({ align: a })}
            className={`px-1.5 py-0.5 text-[10px] rounded ${cfg.align === a ? 'bg-ink-900 text-cream-50' : 'text-ink-500 hover:text-ink-900'}`}
          >
            {a === 'left' ? '⫷' : a === 'center' ? '≡' : '⫸'}
          </button>
        ))}
      </div>
    </>
  );
}

function ShapeOptions({ cfg, onChange }: { cfg: ToolConfig['shape']; onChange: (p: Partial<ToolConfig['shape']>) => void }) {
  return (
    <>
      <div className="inline-flex items-center gap-0.5 rounded border border-cream-400 bg-white p-0.5">
        {(['rect', 'ellipse', 'line'] as const).map((s) => (
          <button
            key={s}
            onClick={() => onChange({ shape: s })}
            className={`px-2 py-0.5 text-[10px] rounded ${cfg.shape === s ? 'bg-ink-900 text-cream-50' : 'text-ink-500 hover:text-ink-900'}`}
          >
            {s === 'rect' ? '矩' : s === 'ellipse' ? '圆' : '线'}
          </button>
        ))}
      </div>
      <ColorSwatch value={cfg.fill ?? '#0F8F6F'} onChange={(v) => onChange({ fill: v })} />
      <NumField label="描边" value={cfg.strokeWidth} onChange={(v) => onChange({ strokeWidth: Math.max(0, Math.min(50, v)) })} min={0} max={50} unit="px" w={60} />
    </>
  );
}
