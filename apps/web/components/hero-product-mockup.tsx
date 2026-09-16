'use client';

/**
 * Hero 产品预览 —— 仿真的 Neptune 对话界面"截图"，纯 CSS + 轻量入场动效（无第三方库）。
 * 进场后元素**依次浮现**：用户气泡 → 工具链 ✓ 一个个亮起 → 结果卡 → 输入框（带闪烁光标），
 * 让首屏第一眼就有"产品在干活"的活感。全部使用既有品牌色（cream / ink / claude），不引入新配色。
 * 尊重 prefers-reduced-motion（直接显示最终态）。
 */

import { useEffect, useState } from 'react';

export function HeroProductMockup() {
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { setPlay(true); return; }
    const t = setTimeout(() => setPlay(true), 300);
    return () => clearTimeout(t);
  }, []);

  // 统一的"依次浮现"样式 + 延迟
  const reveal = `transition-all duration-500 ease-out ${play ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`;
  const ds = (delay: number) => ({ transitionDelay: `${delay}ms` });

  return (
    <div className="relative mx-auto w-full max-w-4xl">
      {/* 背后柔光 */}
      <div aria-hidden className="absolute -inset-x-8 -top-6 bottom-2 -z-10 rounded-[2.5rem] bg-claude-200/20 blur-3xl" />

      {/* 浮动小卡 */}
      <div
        aria-hidden
        className={`hidden md:flex absolute -left-6 top-20 z-20 items-center gap-2 px-3 py-2 rounded-xl bg-white border border-cream-400 shadow-lift text-xs text-ink-700 ${reveal}`}
        style={ds(900)}
      >
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-60 animate-ping" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
        </span>
        实时联网 · 数据可溯源
      </div>
      <div
        aria-hidden
        className={`hidden md:flex absolute -right-5 bottom-12 z-20 items-center gap-2 px-3 py-2 rounded-xl bg-white border border-cream-400 shadow-lift text-xs ${reveal}`}
        style={ds(1100)}
      >
        <span className="text-claude-orange font-serif text-base leading-none">35+</span>
        <span className="text-ink-500">工具收进一个对话框</span>
      </div>

      {/* 应用窗体 */}
      <div className="rounded-2xl border border-cream-400/80 bg-white shadow-lift overflow-hidden">
        {/* 标题栏 */}
        <div className="flex items-center px-4 h-10 bg-cream-100 border-b border-cream-300">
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
            app.neptune.ai · 对话
          </div>
        </div>

        {/* 主体 */}
        <div className="flex h-[340px] sm:h-[380px] text-left">
          {/* 侧栏 */}
          <aside className="hidden sm:flex w-44 flex-col gap-0.5 p-3 bg-cream-50 border-r border-cream-300 text-xs">
            <SideItem active>对话</SideItem>
            <SideItem>AI 作图</SideItem>
            <SideItem>选品调研</SideItem>
            <SideItem>Listing 工作室</SideItem>
            <SideItem>工作流</SideItem>
            <SideItem>技能库</SideItem>
            <div className="mt-auto px-2.5 py-2 rounded-lg bg-claude-50 border border-claude-200 text-claude-700 text-[11px] flex items-center justify-between">
              <span>余额</span>
              <span className="font-medium tabular-nums">4,860</span>
            </div>
          </aside>

          {/* 对话区 */}
          <main className="flex-1 flex flex-col p-4 gap-3 min-w-0">
            {/* 用户气泡 */}
            <div className={`self-end max-w-[88%] bg-white border border-cream-400 rounded-2xl rounded-tr-md px-4 py-2.5 text-[13px] text-ink-800 shadow-soft ${reveal}`} style={ds(200)}>
              帮我分析这款蓝牙耳机的选品潜力，出一版主图，再写英文 Listing。
            </div>

            {/* 助手回复 */}
            <div className="max-w-[94%] space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {['✓ 选品调研', '✓ AI 作图', '✓ Listing 生成'].map((t, i) => (
                  <span
                    key={t}
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] bg-claude-50 text-claude-700 border border-claude-200 ${reveal}`}
                    style={ds(550 + i * 200)}
                  >
                    {t}
                  </span>
                ))}
              </div>
              <div className={`bg-cream-50 border border-cream-300 rounded-2xl rounded-tl-md p-3 text-[13px] text-ink-700 space-y-2.5 ${reveal}`} style={ds(1150)}>
                <p className="leading-relaxed">
                  已完成分析 · 机会评分 <span className="text-claude-700 font-medium">8.4 / 10</span>。竞品集中度低，差评痛点集中在「佩戴舒适」——建议主打人体工学卖点。
                </p>
                <div className="flex gap-2.5">
                  <div className="w-[68px] h-[68px] rounded-lg bg-gradient-to-br from-cream-200 to-claude-100 border border-cream-300 shrink-0 flex items-center justify-center text-2xl">
                    🎧
                  </div>
                  <div className="flex-1 space-y-1.5 pt-0.5">
                    <div className="h-2 rounded bg-cream-300 w-3/4" />
                    <div className="h-2 rounded bg-cream-300 w-full" />
                    <div className="h-2 rounded bg-cream-200 w-5/6" />
                    <div className="h-2 rounded bg-cream-200 w-2/3" />
                  </div>
                </div>
                <div className="text-[11px] text-ink-400 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  来源：实时数据 · 置信度 高
                </div>
              </div>
            </div>

            {/* 输入框（带闪烁光标） */}
            <div className="mt-auto flex items-center gap-2 bg-white border border-cream-400 rounded-xl px-3 py-2.5 text-[13px] text-ink-400">
              <span className="flex items-center flex-1 truncate">
                问 Neptune 任何跨境运营问题，或上传图片 / 文件
                <span className="inline-block w-px h-4 bg-ink-500 ml-0.5 animate-pulse" aria-hidden />
              </span>
              <span className="w-7 h-7 rounded-lg bg-ink-900 text-cream-50 flex items-center justify-center shrink-0">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </span>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

function SideItem({ children, active }: { children: React.ReactNode; active?: boolean }) {
  return (
    <div
      className={`px-2.5 py-1.5 rounded-md flex items-center gap-2 ${
        active ? 'bg-white text-ink-900 font-medium shadow-soft' : 'text-ink-500'
      }`}
    >
      {active && <span className="w-1 h-3.5 rounded-full bg-claude-orange" />}
      <span className={active ? '' : 'ml-3'}>{children}</span>
    </div>
  );
}
