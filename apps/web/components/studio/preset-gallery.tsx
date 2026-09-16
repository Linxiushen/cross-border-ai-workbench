'use client';

/**
 * Preset Gallery —— "风格预设"卡片库。
 *
 * 一个 preset = 一段精心写好的 prompt + 推荐的 featureCode + 缩略图。
 * 用户点击一张 preset → 把 prompt 和 feature 应用到当前生成参数。
 *
 * 数据来源:
 *   - 内置 12+ 个跨境电商常用预设(白底 / 北欧 / 工业风 / 等)
 *   - 后续可接用户自定义 preset 持久化
 *
 * UI:
 *   - 按类别分组(商品 / 模特 / lifestyle / editorial)
 *   - 每张卡片悬浮显示 prompt 完整文字
 *   - 点击应用 + toast 反馈
 */

import { useMemo, useState } from 'react';
import type { StylePreset } from '@/lib/studio/types';

interface Props {
  presets?: StylePreset[];
  onApply: (p: StylePreset) => void;
}

const CATEGORY_LABEL: Record<StylePreset['category'], string> = {
  product: '商品',
  model: '模特',
  lifestyle: '场景',
  editorial: '编辑',
};

export const BUILT_IN_PRESETS: StylePreset[] = [
  // 商品类
  {
    id: 'pure_white_studio',
    name: '纯白 Studio',
    category: 'product',
    prompt: 'product photography on pure white #FFFFFF seamless background, soft studio lighting from upper-left, subtle ground shadow, sharp focus, no reflections, commercial e-commerce hero shot',
    recommendedFeature: 'v03_compose_white_bg',
  },
  {
    id: 'minimal_grey',
    name: '极简灰背景',
    category: 'product',
    prompt: 'product on neutral light grey #EAEAEA seamless background, even diffused soft box lighting, no shadow, centered composition, minimal aesthetic',
    recommendedFeature: 'v03_compose_white_bg',
  },
  {
    id: 'gradient_pastel',
    name: '渐变粉彩',
    category: 'product',
    prompt: 'product on smooth pastel gradient background (cream to peach), soft natural light, dreamy editorial mood, subtle reflection on glossy surface',
    recommendedFeature: 'v03_compose_scene',
  },

  // 模特类
  {
    id: 'model_natural_light',
    name: '自然光人像',
    category: 'model',
    prompt: 'asian female model wearing the product, soft morning window light, candid pose, neutral apartment background, 35mm film aesthetic, shallow depth of field',
    recommendedFeature: 'v03_compose_scene',
  },
  {
    id: 'model_outdoor',
    name: '户外活力',
    category: 'model',
    prompt: 'young athletic model with the product, urban outdoor location, vibrant golden hour light, dynamic action shot, lifestyle commercial photography',
    recommendedFeature: 'v03_compose_scene',
  },

  // 场景类
  {
    id: 'nordic_living',
    name: '北欧客厅',
    category: 'lifestyle',
    prompt: 'product placed in a Nordic-style living room, light oak floor, white walls, green plants, large window with diffused afternoon light, hygge mood, minimalist composition',
    recommendedFeature: 'v03_compose_scene',
  },
  {
    id: 'japanese_minimal',
    name: '日式禅意',
    category: 'lifestyle',
    prompt: 'product on a wabi-sabi wooden surface, tatami background, ikebana flowers nearby, soft side window light, muted earth tones, zen mood',
    recommendedFeature: 'v03_compose_scene',
  },
  {
    id: 'industrial_loft',
    name: '工业 Loft',
    category: 'lifestyle',
    prompt: 'product in an industrial loft setting, exposed brick wall, raw concrete floor, edison bulbs, masculine warm-cool contrast, moody lighting',
    recommendedFeature: 'v03_compose_scene',
  },
  {
    id: 'kitchen_morning',
    name: '清晨厨房',
    category: 'lifestyle',
    prompt: 'product on a marble kitchen counter, fresh fruits and herbs around, morning sunlight through cafe curtains, breakfast vibe, warm tones',
    recommendedFeature: 'v03_compose_scene',
  },

  // 编辑类
  {
    id: 'editorial_paper',
    name: 'Editorial 纸质',
    category: 'editorial',
    prompt: 'product photographed for high-end magazine, on textured cream paper background, careful overhead composition with negative space, serif headline visual, premium catalogue aesthetic',
    recommendedFeature: 'v03_compose_a_plus',
  },
  {
    id: 'editorial_dark',
    name: 'Editorial 暗调',
    category: 'editorial',
    prompt: 'product on dark matte background #2A2724, dramatic single-source side lighting, deep shadows, luxury moody editorial feel',
    recommendedFeature: 'v03_compose_scene',
  },
  {
    id: 'editorial_color_block',
    name: '撞色块',
    category: 'editorial',
    prompt: 'product on bold color-block geometric background (claude-orange + cream), bauhaus poster aesthetic, sharp shadows, contemporary editorial layout',
    recommendedFeature: 'v03_compose_scene',
  },
];

export function PresetGallery({ presets = BUILT_IN_PRESETS, onApply }: Props) {
  const [category, setCategory] = useState<StylePreset['category'] | 'all'>('all');
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    return presets.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (!qq) return true;
      return p.name.toLowerCase().includes(qq) || p.prompt.toLowerCase().includes(qq);
    });
  }, [presets, category, q]);

  return (
    <div className="flex flex-col h-full">
      <div className="px-3 py-2 border-b border-cream-400/60 space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
            风格预设 <span className="text-ink-400 normal-case ml-1 tabular-nums">{filtered.length}/{presets.length}</span>
          </div>
        </div>
        <div className="relative">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索预设..."
            className="w-full pl-6 pr-2 py-1 text-[11px] bg-white border border-cream-300 rounded-md focus:outline-none focus:border-claude-500 focus:shadow-ringClaude transition-all"
          />
          <svg
            width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden
            className="absolute left-1.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
        </div>
        <div className="flex flex-wrap gap-1">
          {(['all', 'product', 'model', 'lifestyle', 'editorial'] as const).map((c) => (
            <button
              key={c}
              onClick={() => setCategory(c)}
              className={`px-2 py-0.5 text-[10px] rounded-full transition-all ${
                category === c
                  ? 'bg-claude-orange text-white shadow-soft'
                  : 'bg-white border border-cream-400 text-ink-600 hover:border-ink-300 hover:text-ink-900'
              }`}
            >
              {c === 'all' ? '全部' : CATEGORY_LABEL[c]}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <div className="text-3xl mb-2 opacity-50">🎨</div>
            <div className="text-xs text-ink-500">没找到匹配的预设</div>
          </div>
        ) : (
          filtered.map((p) => <PresetCard key={p.id} p={p} onApply={() => onApply(p)} />)
        )}
      </div>
    </div>
  );
}

function PresetCard({ p, onApply }: { p: StylePreset; onApply: () => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      onClick={onApply}
      onDoubleClick={() => setExpanded((v) => !v)}
      className="group relative w-full text-left p-2.5 bg-white border border-cream-300 rounded-md hover:border-claude-300 hover:shadow-soft hover:-translate-y-[1px] transition-all overflow-hidden"
    >
      <div className="flex items-center justify-between">
        <div className="text-[12px] font-medium text-ink-900 leading-tight">{p.name}</div>
        <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-cream-200 text-ink-600 font-medium uppercase tracking-wider">
          {CATEGORY_LABEL[p.category]}
        </span>
      </div>
      <div className={`mt-1.5 text-[10px] text-ink-500 leading-snug ${expanded ? '' : 'line-clamp-2'}`}>
        {p.prompt}
      </div>
      <div className="flex items-center justify-between mt-1.5 text-[9px]">
        {p.recommendedFeature && (
          <span className="text-ink-400 font-mono truncate">{p.recommendedFeature}</span>
        )}
        <span
          onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
          className="ml-auto text-ink-400 hover:text-ink-700 cursor-pointer select-none"
        >
          {expanded ? '收起' : '展开'}
        </span>
      </div>
      <span aria-hidden className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500" />
    </button>
  );
}
