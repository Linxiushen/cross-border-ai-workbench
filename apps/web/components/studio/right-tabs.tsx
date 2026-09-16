'use client';

/**
 * Right Tabs —— 右侧多 tab 容器(Layers / Variants / Assets / Presets / Props)。
 *
 * 设计:
 *   - 顶部一排 tab 按钮(图标 + 文字)
 *   - 当前 tab 高亮 + 下边带条
 *   - 内容区垂直占满
 *   - tab 状态持久化到 localStorage(用户切回来还在原 tab)
 */

import { useEffect, useState } from 'react';

export type TabKey = 'props' | 'layers' | 'variants' | 'assets' | 'presets';

interface TabDef {
  key: TabKey;
  label: string;
  icon: React.ReactNode;
}

const ICON_PROPS: React.SVGProps<SVGSVGElement> = {
  width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
  stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
};

const TABS: TabDef[] = [
  { key: 'props',    label: '参数',
    icon: <svg {...ICON_PROPS}><circle cx="12" cy="12" r="3" /><path d="M19 12 a7 7 0 0 0 -0.5 -2.5 l2 -1.5 -2 -3 -2 1 a7 7 0 0 0 -2 -1 l -0.5 -2.5 h-4 l -0.5 2.5 a7 7 0 0 0 -2 1 l-2 -1 -2 3 2 1.5 a7 7 0 0 0 -0.5 2.5 a7 7 0 0 0 0.5 2.5 l-2 1.5 2 3 2 -1 a7 7 0 0 0 2 1 l 0.5 2.5 h4 l 0.5 -2.5 a7 7 0 0 0 2 -1 l2 1 2 -3 -2 -1.5 a7 7 0 0 0 0.5 -2.5 Z" /></svg> },
  { key: 'layers',   label: '图层',
    icon: <svg {...ICON_PROPS}><polygon points="12 2 2 8 12 14 22 8" /><polyline points="2 16 12 22 22 16" /></svg> },
  { key: 'variants', label: '变体',
    icon: <svg {...ICON_PROPS}><rect x="3" y="3" width="8" height="8" rx="1" /><rect x="13" y="3" width="8" height="8" rx="1" /><rect x="3" y="13" width="8" height="8" rx="1" /><rect x="13" y="13" width="8" height="8" rx="1" /></svg> },
  { key: 'assets',   label: '资产',
    icon: <svg {...ICON_PROPS}><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10.5" r="1.5" /><path d="M21 16 L16 11 L5 19" /></svg> },
  { key: 'presets',  label: '预设',
    icon: <svg {...ICON_PROPS}><path d="M12 2 L13.5 8.5 L20 10 L13.5 11.5 L12 18 L10.5 11.5 L4 10 L10.5 8.5 Z" /></svg> },
];

const LS_KEY = 'neptune_studio_right_tab';

interface Props {
  initial?: TabKey;
  /** 受控模式 */
  value?: TabKey;
  onChange?: (k: TabKey) => void;
  /** 每个 tab 对应内容 */
  panels: Partial<Record<TabKey, React.ReactNode>>;
  /** 是否显示某 tab 的小红点(有新事件) */
  badges?: Partial<Record<TabKey, number | true>>;
}

export function RightTabs({ initial = 'props', value, onChange, panels, badges }: Props) {
  const [internal, setInternal] = useState<TabKey>(initial);
  const active = value ?? internal;

  // 加载持久化
  useEffect(() => {
    if (value !== undefined) return;
    if (typeof localStorage === 'undefined') return;
    const saved = localStorage.getItem(LS_KEY) as TabKey | null;
    if (saved && TABS.some((t) => t.key === saved)) {
      setInternal(saved);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(k: TabKey) {
    if (onChange) onChange(k);
    if (value === undefined) setInternal(k);
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, k);
  }

  return (
    <div className="flex flex-col h-full">
      {/* tab 头 */}
      <div className="flex shrink-0 border-b border-cream-400/60 bg-cream-100/30">
        {TABS.map((t) => {
          const isActive = t.key === active;
          const badge = badges?.[t.key];
          return (
            <button
              key={t.key}
              onClick={() => pick(t.key)}
              className={`group relative flex-1 flex flex-col items-center justify-center py-2 gap-0.5 text-[10px] transition-colors ${
                isActive
                  ? 'text-claude-orange font-medium bg-white'
                  : 'text-ink-500 hover:text-ink-900 hover:bg-cream-200/40'
              }`}
              title={t.label}
            >
              <span>{t.icon}</span>
              <span>{t.label}</span>
              {badge && (
                <span
                  className="absolute top-1 right-1/2 translate-x-3 min-w-[14px] h-[14px] px-1 inline-flex items-center justify-center rounded-full text-[9px] font-medium bg-claude-orange text-white"
                >
                  {badge === true ? '' : badge}
                </span>
              )}
              {isActive && (
                <span aria-hidden className="absolute bottom-0 left-2 right-2 h-[2px] bg-claude-orange rounded-full" />
              )}
            </button>
          );
        })}
      </div>

      {/* tab 内容 */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {panels[active] ?? <EmptyTab label={TABS.find((t) => t.key === active)?.label ?? active} />}
      </div>
    </div>
  );
}

function EmptyTab({ label }: { label: string }) {
  return (
    <div className="px-4 py-10 text-center">
      <div className="text-xs text-ink-400">「{label}」面板暂未启用</div>
    </div>
  );
}
