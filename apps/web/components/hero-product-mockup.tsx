'use client';

/**
 * Hero 产品预览 —— 仿真的 Neptune 对话界面"截图"，纯 CSS + 轻量入场动效（无第三方库）。
 * 进场后元素**依次浮现**：用户气泡 → 工具链 ✓ 一个个亮起 → 结果卡 → 输入框（带闪烁光标），
 * 让首屏第一眼就有"产品在干活"的活感。全部使用既有品牌色（cream / ink / claude），不引入新配色。
 * 尊重 prefers-reduced-motion（直接显示最终态）。
 */

import { useEffect, useState } from 'react';
import { Headphones } from 'lucide-react';

const HERO_TOOLS = [
  { label: '选品调研', text: '检索竞品数据' },
  { label: 'AI 作图', text: '生成商品主图' },
  { label: 'Listing 生成', text: '整理英文文案' },
] as const;

export function HeroProductMockup() {
  const [play, setPlay] = useState(false);
  const [activeTool, setActiveTool] = useState(0);

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setPlay(true);
      return;
    }
    const t = setTimeout(() => setPlay(true), 300);
    const cycle = window.setInterval(() => {
      setActiveTool((current) => (current + 1) % HERO_TOOLS.length);
    }, 1900);
    return () => {
      clearTimeout(t);
      clearInterval(cycle);
    };
  }, []);

  // 统一的"依次浮现"样式 + 延迟
  const reveal = `transition-[opacity,transform] duration-300 ease-out ${play ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`;
  const ds = (delay: number) => ({ transitionDelay: `${delay}ms` });

  return (
    <div className="hero-mockup-shell relative mx-auto w-full max-w-4xl">
      {/* 浮动小卡 */}
      <div
        aria-hidden
        className={`hero-float-card hero-float-card-a material-card hidden lg:flex absolute -left-4 top-20 z-20 items-center gap-2 px-3 py-2 rounded-full bg-white shadow-soft text-xs text-ink-700 ${reveal}`}
        style={ds(900)}
      >
        <span className="relative flex h-1.5 w-1.5">
          <span className="hero-live-ping absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-60" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
        </span>
        实时联网 · 数据可溯源
      </div>
      <div
        aria-hidden
        className={`hero-float-card hero-float-card-b material-card hidden lg:flex absolute -right-4 bottom-12 z-20 items-center gap-2 px-3 py-2 rounded-full bg-white shadow-soft text-xs ${reveal}`}
        style={ds(1100)}
      >
        <span className="text-ink-900 font-semibold text-base leading-none">35+</span>
        <span className="text-ink-500">工具收进一个对话框</span>
      </div>

      {/* 应用窗体 */}
      <div className="hero-mockup-window material-inset rounded-[26px] border border-cream-300/70 bg-cream-100 p-2.5 shadow-soft overflow-hidden">
        <span className="hero-window-sweep" aria-hidden="true" />
        {/* 标题栏 */}
        <div className="flex items-center px-3 h-10 bg-cream-100">
          <span className="flex gap-1.5">
            <span className="w-3 h-3 rounded-full bg-cream-400" />
            <span className="w-3 h-3 rounded-full bg-cream-400" />
            <span className="w-3 h-3 rounded-full bg-cream-400" />
          </span>
          <div className="mx-auto flex items-center gap-1.5 text-[11px] text-ink-400">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="5" y="11" width="14" height="9" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
            工作站预览 · 示例任务
          </div>
          <div className="hero-live-badge hidden items-center gap-1.5 rounded-full border border-cream-300/80 bg-white/60 px-2 py-1 text-[10px] font-medium text-ink-500 sm:inline-flex">
            <span className="hero-live-dot h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
            LIVE
          </div>
        </div>

        {/* 主体 */}
        <div className="flex h-[360px] gap-2.5 sm:h-[390px] text-left">
          {/* 侧栏 */}
          <aside className="tone-lavender hidden sm:flex w-44 flex-col gap-1 rounded-[20px] p-3 text-xs">
            <SideItem active>对话</SideItem>
            <SideItem>AI 作图</SideItem>
            <SideItem>选品调研</SideItem>
            <SideItem>Listing 工作室</SideItem>
            <SideItem>工作流</SideItem>
            <SideItem>技能库</SideItem>
            <div className="mt-auto px-3 py-3 rounded-[14px] bg-white/65 text-ink-700 text-[11px] flex items-center justify-between">
              <span>余额</span>
              <span className="font-medium tabular-nums">4,860</span>
            </div>
          </aside>

          {/* 对话区 */}
          <div className="material-card flex-1 flex flex-col rounded-[20px] bg-white p-4 gap-3 min-w-0">
            {/* 用户气泡 */}
            <div className={`tone-lavender self-end max-w-[88%] rounded-[16px] rounded-tr-md px-4 py-2.5 text-[13px] text-ink-800 ${reveal}`} style={ds(200)}>
              帮我分析这款蓝牙耳机的选品潜力，出一版主图，再写英文 Listing。
            </div>

            {/* 助手回复 */}
            <div className="max-w-[94%] space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {HERO_TOOLS.map((tool, i) => (
                  <span
                    key={tool.label}
                    className={`hero-tool-chip tone-mint inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] text-ink-700 ${activeTool === i ? 'hero-tool-chip-active' : ''} ${reveal}`}
                    style={ds(550 + i * 200)}
                  >
                    <span className="hero-tool-check" aria-hidden="true">✓</span>
                    {tool.label}
                  </span>
                ))}
              </div>
              <div className={`hero-result-card material-inset relative overflow-hidden bg-cream-100 rounded-[16px] rounded-tl-md p-3 text-[12px] text-ink-700 space-y-2.5 ${reveal}`} style={ds(1150)}>
                <span className="hero-result-sweep" aria-hidden="true" />
                <p className="leading-relaxed">
                  已完成分析 · 机会评分 <span className="text-claude-700 font-medium">8.4 / 10</span>。竞品集中度低，差评痛点集中在「佩戴舒适」——建议主打人体工学卖点。
                </p>
                <div className="flex gap-2.5">
                  <div className="tone-butter w-[60px] h-[60px] rounded-[14px] shrink-0 flex items-center justify-center text-ink-800">
                    <Headphones size={30} strokeWidth={1.4} aria-hidden="true" />
                  </div>
                  <div className="flex-1 space-y-1.5 pt-0.5">
                    <div className="h-2 rounded bg-cream-300 w-3/4" />
                    <div className="h-2 rounded bg-cream-300 w-full" />
                    <div className="h-2 rounded bg-cream-200 w-5/6" />
                    <div className="h-2 rounded bg-cream-200 w-2/3" />
                  </div>
                </div>
                <div className="text-[11px] text-ink-400 flex items-center gap-1.5">
                  <span className="hero-live-dot w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  来源：实时数据 · 置信度 高
                </div>
                <div className="hero-signal-row flex items-center gap-2 text-[10px] text-ink-400">
                  <span className="hero-signal-bars inline-flex items-end gap-0.5 h-3" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                  <span>{HERO_TOOLS[activeTool].text}</span>
                  <span className="ml-auto tabular-nums text-ink-300">实时同步</span>
                </div>
              </div>
            </div>

            <div className={`hero-runline flex items-center gap-2 text-[10px] text-ink-400 ${reveal}`} style={ds(1350)}>
              <span className="hero-runline-track flex-1" aria-hidden="true"><span /></span>
              <span className="min-w-[76px] text-right">{HERO_TOOLS[activeTool].text}</span>
            </div>

            {/* 输入框（带闪烁光标） */}
            <div className="material-inset mt-auto flex items-center gap-2 bg-cream-100 rounded-[16px] px-3 py-2.5 text-[12px] text-ink-400">
              <span className="flex items-center flex-1 truncate">
                问 Neptune 任何跨境运营问题，或上传图片 / 文件
                <span className="hero-input-caret inline-block w-px h-4 bg-ink-500 ml-0.5" aria-hidden />
              </span>
              <span className="w-7 h-7 rounded-full bg-ink-900 text-cream-50 flex items-center justify-center shrink-0">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SideItem({ children, active }: { children: React.ReactNode; active?: boolean }) {
  return (
    <div
      className={`px-3 py-2.5 rounded-full flex items-center gap-2 ${
        active ? 'bg-white text-ink-900 font-medium shadow-soft' : 'text-ink-500'
      }`}
    >
      {active && <span className="w-1 h-3.5 rounded-full bg-claude-orange" />}
      <span className={active ? '' : 'ml-3'}>{children}</span>
    </div>
  );
}
