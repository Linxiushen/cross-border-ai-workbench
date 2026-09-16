'use client';

/**
 * Properties Panel —— 右侧 "参数" tab 的内容。
 *
 * 三段:
 *   1. 当前能力(只读展示 + 描述)
 *   2. 原图(可选,小型 upload slot)
 *   3. 生成参数(Prompt / 数量 / 优先级 / 高级)
 *   4. 任务状态卡
 *   5. 主 CTA: 生成
 *
 * 不持有状态,全部 props-driven,便于 Studio 页面集中调度。
 */

import type { FeatureMeta, ImageJobDetail } from '@linkfox/shared';
import { FileUploader, type UploadedFile } from '@/components/upload/file-uploader';

interface Props {
  feature: FeatureMeta | undefined;
  prompt: string;
  onPrompt: (v: string) => void;
  count: number;
  onCount: (v: number) => void;
  priority: 'normal' | 'high';
  onPriority: (v: 'normal' | 'high') => void;
  /** 高级:种子 / 风格强度 / 等 */
  advanced: {
    seed: string;
    styleStrength: number; // 0..1
    guidance: number;       // 1..20
    steps: number;          // 10..50
  };
  onAdvanced: (patch: Partial<Props['advanced']>) => void;

  sourceAsset: UploadedFile | null;
  onSource: (a: UploadedFile | null) => void;

  activeJobId: string | null;
  jobDetail: ImageJobDetail | null;
  isGenerating: boolean;
  canGenerate: boolean;
  onGenerate: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '正在生成',
  done: '完成',
  failed: '失败',
  canceled: '已取消',
};

export function PropertiesPanel({
  feature, prompt, onPrompt, count, onCount, priority, onPriority,
  advanced, onAdvanced,
  sourceAsset, onSource,
  activeJobId, jobDetail, isGenerating, canGenerate, onGenerate,
}: Props) {
  return (
    <div className="flex flex-col h-full">
      {/* 当前能力 */}
      <div className="px-4 py-3 border-b border-cream-400/60 shrink-0">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">当前能力</div>
        <div className="font-serif text-base text-ink-900 leading-snug">{feature?.label ?? '—'}</div>
        <div className="text-[10px] text-ink-400 mt-0.5 font-mono">{feature?.code ?? '-'}</div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 原图(可选) */}
        {feature?.acceptsSource && (
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">
              原图 {sourceAsset ? null : <span className="text-claude-orange">*</span>}
            </label>
            {sourceAsset ? (
              <div className="flex items-center gap-2.5 p-2 bg-white border border-cream-400 rounded-lg">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={sourceAsset.cdnUrl} alt="" className="w-14 h-14 rounded-md object-cover bg-cream-100 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-ink-800 truncate">{sourceAsset.name}</div>
                  <div className="text-[10px] text-ink-400 mt-0.5 font-mono truncate">{sourceAsset.mimeType}</div>
                </div>
                <button
                  onClick={() => onSource(null)}
                  className="text-[11px] text-ink-400 hover:text-red-500 px-2 py-1 rounded transition-colors shrink-0"
                  aria-label="移除原图"
                >
                  移除
                </button>
              </div>
            ) : (
              <FileUploader onUploaded={onSource} />
            )}
            <div className="text-[10px] text-ink-400 mt-1.5">JPG/PNG/WEBP/MP4 · ≤ 50MB · 建议 ≥ 1024×1024</div>
          </div>
        )}

        {/* Prompt */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            Prompt <span className="text-ink-400 font-normal">(可选)</span>
          </label>
          <textarea
            value={prompt}
            onChange={(e) => onPrompt(e.target.value)}
            rows={5}
            placeholder="例如:放在北欧风格客厅,午后阳光,柔和色调,木质地板..."
            className="w-full px-3 py-2.5 text-sm bg-white border border-cream-400 rounded-lg
                       focus:outline-none focus:border-claude-500 focus:shadow-ringClaude
                       placeholder-ink-400 transition-all resize-none"
          />
          <div className="text-[10px] text-ink-400 mt-1 flex justify-between">
            <span>留空 → 系统自动补 prompt</span>
            <span className="tabular-nums">{prompt.length}</span>
          </div>
        </div>

        {/* 数量 */}
        <div>
          <label className="flex items-center justify-between text-xs font-medium text-ink-700 mb-1.5">
            <span>出图数量</span>
            <span className="text-claude-orange tabular-nums">{count}</span>
          </label>
          <input
            type="range"
            min={1}
            max={6}
            value={count}
            onChange={(e) => onCount(Number(e.target.value))}
            className="w-full accent-claude-orange"
          />
          <div className="flex justify-between text-[10px] text-ink-400 mt-1 tabular-nums">
            {[1, 2, 3, 4, 5, 6].map((n) => <span key={n}>{n}</span>)}
          </div>
        </div>

        {/* 优先级 */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">优先级</label>
          <div className="flex gap-1.5">
            {(['normal', 'high'] as const).map((p) => (
              <button
                key={p}
                onClick={() => onPriority(p)}
                className={`flex-1 px-3 py-2 rounded-lg text-xs border transition-all ${
                  priority === p
                    ? 'border-claude-300 bg-claude-50 text-claude-700 font-medium'
                    : 'border-cream-400 bg-white text-ink-600 hover:border-ink-300'
                }`}
              >
                {p === 'normal' ? '标准' : '高优先 ⚡'}
              </button>
            ))}
          </div>
        </div>

        {/* 高级 */}
        <details className="rounded-lg border border-cream-400 bg-white">
          <summary className="px-3 py-2 text-xs text-ink-700 cursor-pointer select-none flex items-center justify-between">
            <span>高级参数</span>
            <span className="text-ink-400">▾</span>
          </summary>
          <div className="px-3 pb-3 pt-1 space-y-3">
            <Field label="种子" hint="留空 = 随机;填同一个数能复现">
              <input
                value={advanced.seed}
                onChange={(e) => onAdvanced({ seed: e.target.value.replace(/[^0-9-]/g, '') })}
                placeholder="random"
                className="w-full px-2 py-1.5 text-xs bg-cream-50 border border-cream-400 rounded focus:outline-none focus:border-claude-500"
              />
            </Field>
            <SliderField
              label="风格强度"
              value={advanced.styleStrength}
              min={0} max={1} step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => onAdvanced({ styleStrength: v })}
              hint="越高越偏 prompt,越低越保留原图"
            />
            <SliderField
              label="Guidance"
              value={advanced.guidance}
              min={1} max={20} step={0.5}
              format={(v) => v.toFixed(1)}
              onChange={(v) => onAdvanced({ guidance: v })}
              hint="CFG · 模型听 prompt 的程度;7-12 居多"
            />
            <SliderField
              label="采样步数"
              value={advanced.steps}
              min={10} max={50} step={2}
              format={(v) => `${v} 步`}
              onChange={(v) => onAdvanced({ steps: v })}
              hint="多 = 质量高但慢"
            />
          </div>
        </details>

        {/* 任务状态卡 */}
        {activeJobId && jobDetail && (
          <div className="px-3 py-2.5 rounded-lg bg-white border border-cream-400 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-ink-500">状态</span>
              <span className={`inline-flex items-center gap-1.5 ${
                jobDetail.status === 'done' ? 'text-emerald-600'
                : jobDetail.status === 'failed' ? 'text-red-600'
                : 'text-claude-600'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full ${
                  jobDetail.status === 'done' ? 'bg-emerald-500'
                  : jobDetail.status === 'failed' ? 'bg-red-500'
                  : 'bg-claude-500 animate-pulse'
                }`} />
                {STATUS_LABEL[jobDetail.status] ?? jobDetail.status}
              </span>
            </div>
            {jobDetail.errorMsg && (
              <div className="mt-2 text-[11px] text-red-600 break-words">{jobDetail.errorMsg}</div>
            )}
            <div className="mt-1.5 text-[10px] text-ink-400 font-mono truncate" title={activeJobId}>
              {activeJobId.slice(0, 8)}…
            </div>
          </div>
        )}
      </div>

      {/* 主 CTA */}
      <div className="p-3 border-t border-cream-400/60 bg-cream-50/80 shrink-0">
        <button
          onClick={onGenerate}
          disabled={!canGenerate}
          className="group w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-lg font-medium text-sm
                     bg-ink-900 text-cream-50 shadow-soft
                     hover:bg-ink-800 hover:shadow-lift hover:-translate-y-[1px]
                     active:translate-y-0
                     disabled:bg-ink-300 disabled:shadow-none disabled:hover:translate-y-0 disabled:cursor-not-allowed
                     transition-all duration-150"
        >
          {isGenerating ? (
            <>
              <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
                <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
              </svg>
              生成中…
            </>
          ) : (
            <>
              <SparkleIcon /> 生成 {count} 张{priority === 'high' && <span className="text-[10px] opacity-80">⚡</span>}
            </>
          )}
        </button>
        <div className="mt-1.5 text-[10px] text-ink-400 text-center">
          {!canGenerate && feature?.acceptsSource && !sourceAsset
            ? '请先在上面或画布上传原图'
            : '点击 ⌘↵ 一键生成'}
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[11px] font-medium text-ink-700 mb-1">{label}</label>
      {children}
      {hint && <div className="text-[10px] text-ink-400 mt-1">{hint}</div>}
    </div>
  );
}

function SliderField({
  label, value, min, max, step, format, onChange, hint,
}: {
  label: string;
  value: number;
  min: number; max: number; step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  hint?: string;
}) {
  return (
    <div>
      <label className="flex items-center justify-between text-[11px] font-medium text-ink-700 mb-1">
        <span>{label}</span>
        <span className="text-claude-orange tabular-nums">{format(value)}</span>
      </label>
      <input
        type="range"
        min={min} max={max} step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-claude-orange"
      />
      {hint && <div className="text-[10px] text-ink-400 mt-1">{hint}</div>}
    </div>
  );
}

function SparkleIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 4 L13.5 10.5 L20 12 L13.5 13.5 L12 20 L10.5 13.5 L4 12 L10.5 10.5 Z" />
    </svg>
  );
}
