'use client';

import { useState } from 'react';
import type { WfTemplateSummary } from '@/lib/api-ext';

/**
 * 单张模板卡片 —— gallery 里的"成品菜",点 "克隆" 进入 builder 调参。
 *
 * 视觉: cream-50 卡 / claude-orange hover / difficulty 用色块 / 估时 + tag chips。
 */

const CATEGORY_LABEL: Record<string, string> = {
  listing: 'Listing',
  ppc: 'PPC',
  voc: 'VOC',
  inventory: '库存',
  opportunity: '选品',
  profit: '利润',
  compliance: '合规',
  onboarding: '引导',
};

const DIFFICULTY_COLOR: Record<string, string> = {
  beginner: 'bg-emerald-100 text-emerald-700',
  intermediate: 'bg-amber-100 text-amber-700',
  advanced: 'bg-claude-100 text-claude-700',
};

const DIFFICULTY_LABEL: Record<string, string> = {
  beginner: '入门',
  intermediate: '进阶',
  advanced: '高阶',
};

const ICON: Record<string, string> = {
  'check-circle': '✓',
  'rotate-ccw': '↻',
  gauge: '⚡',
  'message-square': '💬',
  package: '📦',
  compass: '🧭',
  'trending-up': '📈',
  'shield-alert': '🛡',
  image: '🎨',
  'user-plus': '👤',
};

function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}分`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`;
  return `${Math.round(sec / 86400)}天`;
}

export function TemplateCard({
  template,
  onPreview,
  onClone,
  busy,
}: {
  template: WfTemplateSummary;
  onPreview: () => void;
  onClone: () => void;
  busy?: boolean;
}) {
  const [hovering, setHovering] = useState(false);

  return (
    <div
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      className={`material-card flex flex-col gap-4 rounded-[24px] p-6 transition-all ${
        hovering ? 'shadow-lift -translate-y-0.5' : ''
      }`}
    >
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-2xl ${template.difficulty === 'beginner' ? 'tone-mint' : template.difficulty === 'intermediate' ? 'tone-butter' : 'tone-lavender'}`}>
          {ICON[template.icon] ?? '⚙️'}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            <h3 className="font-semibold text-ink-900 truncate">{template.name}</h3>
            <span className={`text-[10px] px-1.5 py-0.5 rounded ${DIFFICULTY_COLOR[template.difficulty]}`}>
              {DIFFICULTY_LABEL[template.difficulty]}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-ink-500">
            <span>{CATEGORY_LABEL[template.category] ?? template.category}</span>
            <span className="text-ink-300">·</span>
            <span>~{fmtDuration(template.estimatedDurationSec)}</span>
          </div>
        </div>
      </div>

      {/* Description */}
      <p className="text-sm text-ink-600 leading-relaxed line-clamp-2">{template.shortDescription}</p>

      {/* Highlights */}
      <ul className="space-y-1">
        {template.highlights.slice(0, 3).map((h, i) => (
          <li key={i} className="text-xs text-ink-600 flex items-start gap-1.5">
            <span className="text-claude-orange mt-0.5 shrink-0">•</span>
            <span>{h}</span>
          </li>
        ))}
      </ul>

      {/* Tags */}
      <div className="flex flex-wrap gap-1">
        {template.tags.slice(0, 4).map((t) => (
          <span key={t} className="text-[10px] px-1.5 py-0.5 bg-cream-100 text-ink-500 rounded">
            #{t}
          </span>
        ))}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 mt-1 pt-3 border-t border-cream-200">
        <button
          onClick={onPreview}
          className="text-xs text-ink-600 hover:text-ink-900 px-2 py-1.5 rounded hover:bg-cream-100 transition-colors"
        >
          预览 DAG
        </button>
        <button
          onClick={onClone}
          disabled={busy}
          className="ml-auto rounded-full bg-ink-900 px-4 py-2 text-xs text-white transition-colors hover:bg-ink-800 disabled:opacity-50"
        >
          {busy ? '克隆中…' : '使用此模板 →'}
        </button>
      </div>
    </div>
  );
}
