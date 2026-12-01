'use client';

/**
 * Mobile preview pane — Helium 10 / Shopify style.
 * Renders title + main image + bullets + description like an Amazon mobile PDP.
 * No external deps; pure Tailwind + cream/ink/claude-orange tokens.
 */

import { useMemo } from 'react';

type DeviceMode = 'mobile' | 'desktop' | 'snippet';

export interface MobilePreviewProps {
  title: string;
  bullets: string[];
  description: string;
  imageUrl?: string | null;
  brand?: string | null;
  marketplace?: string;
  mode: DeviceMode;
  setMode: (m: DeviceMode) => void;
  highlightTerms?: string[];
}

function highlight(text: string, terms: string[]): React.ReactNode {
  const filtered = terms.map((t) => t.trim()).filter((t) => t.length >= 2);
  if (!text || filtered.length === 0) return text;
  // build a case-insensitive alternation; escape regex chars
  const esc = filtered
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length); // longest first
  const re = new RegExp(`(${esc.join('|')})`, 'gi');
  const parts = text.split(re);
  return parts.map((p, i) =>
    re.test(p) && i % 2 === 1 ? (
      <mark
        key={i}
        className="bg-[#eae5fa] text-[#543c7a] rounded px-0.5 mx-[-1px]"
      >
        {p}
      </mark>
    ) : (
      <span key={i}>{p}</span>
    ),
  );
}

export function MobilePreview(props: MobilePreviewProps) {
  const {
    title,
    bullets,
    description,
    imageUrl,
    brand,
    marketplace,
    mode,
    setMode,
    highlightTerms = [],
  } = props;

  const titleNode = useMemo(
    () => highlight(title || '(无标题)', highlightTerms),
    [title, highlightTerms],
  );

  if (mode === 'snippet') {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
        <PreviewToolbar mode={mode} setMode={setMode} />
        <div className="mt-4 border border-[#e5e7eb] rounded-xl p-3 flex gap-3 bg-[#ffffff]">
          <div className="w-20 h-20 shrink-0 rounded-md bg-[#ffffff] border border-[#e5e7eb] grid place-items-center text-[#6b7280] text-xs overflow-hidden">
            {imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={imageUrl} alt="" className="w-full h-full object-cover" />
            ) : (
              'IMG'
            )}
          </div>
          <div className="min-w-0">
            <div className="text-[13px] text-[#0F1111] leading-snug line-clamp-2">
              {titleNode}
            </div>
            <div className="mt-1 text-[11px] text-[#b45309]">★★★★☆ (1,284)</div>
            <div className="mt-0.5 text-[13px] font-medium text-[#0F1111]">
              $29.<span className="text-[10px]">99</span>{' '}
              <span className="text-[10px] text-[#6b7280] line-through ml-1">$39.99</span>
            </div>
            <div className="mt-0.5 text-[10px] text-[#047857]">Prime · 明日送达</div>
          </div>
        </div>
        <p className="mt-3 text-[10px] text-ink-400 leading-relaxed">
          预览仿 Amazon 搜索结果卡片 · 标题截断 ~80 字符
        </p>
      </div>
    );
  }

  const frameCls =
    mode === 'mobile'
      ? 'w-full max-w-[300px] mx-auto rounded-[28px] border-[10px] border-[#232126] bg-[#ffffff] shadow-soft overflow-hidden'
      : 'w-full rounded-xl border border-[#d1d5db] bg-[#ffffff] shadow-soft overflow-hidden';

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <PreviewToolbar mode={mode} setMode={setMode} />

      <div className="mt-4">
        <div className={frameCls}>
          {/* notch / nav */}
          {mode === 'mobile' && (
            <div className="h-6 bg-[#232126] flex items-center justify-center">
              <div className="w-16 h-1.5 rounded-full bg-[#4e4954]" />
            </div>
          )}
          <div className="bg-[#131A22] text-white text-[10px] px-3 py-1.5 flex items-center justify-between">
            <span>amazon · {marketplace ?? 'US'}</span>
            <span className="opacity-70">🛒</span>
          </div>

          {/* Image */}
          <div className="aspect-square bg-[#f7f7f7] grid place-items-center text-[#6b7280] border-b border-[#e5e7eb] overflow-hidden">
            {imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={imageUrl} alt="" className="w-full h-full object-contain" />
            ) : (
              <div className="text-center">
                <div className="text-3xl mb-1">▢</div>
                <div className="text-[10px]">主图占位</div>
              </div>
            )}
          </div>

          {/* PDP body */}
          <div className="p-3 bg-[#ffffff]">
            {brand && (
              <div className="text-[10px] text-[#007185] font-medium uppercase mb-0.5">
                Visit the {brand} Store
              </div>
            )}
            <div className="text-[13px] leading-snug text-[#0F1111]">{titleNode}</div>

            <div className="mt-1.5 flex items-center gap-1.5">
              <span className="text-[#b45309] text-[11px]">★★★★☆</span>
              <span className="text-[10px] text-[#007185]">1,284 ratings</span>
            </div>

            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-[10px] text-[#b91c1c]">-25%</span>
              <span className="text-[18px] text-[#0F1111] font-medium leading-none">
                $29.<span className="text-[10px]">99</span>
              </span>
            </div>
            <div className="text-[10px] text-[#047857] mt-0.5">
              Prime · FREE delivery 明天
            </div>

            <div className="mt-3 border-t border-[#e5e7eb] pt-2.5">
              <div className="text-[11px] font-bold text-[#0F1111] mb-1.5">
                About this item
              </div>
              <ul className="space-y-1 list-disc list-inside marker:text-[#6b7280]">
                {(bullets ?? []).slice(0, 5).map((b, i) => (
                  <li
                    key={i}
                    className="text-[11px] text-[#0F1111] leading-relaxed"
                  >
                    {highlight(b, highlightTerms)}
                  </li>
                ))}
                {(!bullets || bullets.length === 0) && (
                  <li className="text-[11px] text-[#6b7280] italic">无要点</li>
                )}
              </ul>
            </div>

            {description && (
              <div className="mt-3 border-t border-[#e5e7eb] pt-2.5">
                <div className="text-[11px] font-bold text-[#0F1111] mb-1.5">
                  Product description
                </div>
                <p className="text-[11px] text-[#0F1111] leading-relaxed line-clamp-6 whitespace-pre-wrap">
                  {highlight(description, highlightTerms)}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
      <p className="mt-3 text-[10px] text-ink-400 leading-relaxed text-center">
        实时预览 · 输入即刷新 · {mode === 'mobile' ? '375 × 自适应' : '桌面布局'}
      </p>
    </div>
  );
}

function PreviewToolbar({
  mode,
  setMode,
}: {
  mode: DeviceMode;
  setMode: (m: DeviceMode) => void;
}) {
  const tabs: { id: DeviceMode; label: string }[] = [
    { id: 'mobile', label: '手机' },
    { id: 'desktop', label: '桌面' },
    { id: 'snippet', label: '搜索结果' },
  ];
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="whitespace-nowrap text-sm font-semibold text-ink-900">实时预览</h3>
      <div className="material-inset inline-flex rounded-full border border-cream-300/60 p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={mode === t.id}
            onClick={() => setMode(t.id)}
            className={[
              'whitespace-nowrap px-2.5 py-1 text-[11px] rounded-full font-medium transition-colors',
              mode === t.id
                ? 'material-button bg-ink-900 text-white'
                : 'text-ink-500 hover:text-ink-700',
            ].join(' ')}
          >
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}
