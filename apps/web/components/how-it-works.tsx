'use client';

/**
 * 「三步上手」—— 落地页流程区。滚动进入视口后三步错峰浮现；桌面端有一条贯穿的虚线把三步连起来。
 * 全部既有品牌色（cream / ink / claude），尊重 prefers-reduced-motion。
 */

import { useEffect, useRef, useState } from 'react';

const STEPS = [
  {
    no: '01',
    title: '说出需求',
    desc: '像跟同事说话一样：「帮我调研斗柜品类、出一版主图、再写英文 Listing」。支持上传图片 / 表格 / 文件夹。',
    icon: <ChatIcon />,
  },
  {
    no: '02',
    title: 'AI 自动规划并执行',
    desc: '联网搜索、调用 77 个工具、多步骤自动完成 —— 全程透明可见，每一步用了什么数据都能溯源。',
    icon: <SparkIcon />,
  },
  {
    no: '03',
    title: '拿走可用结果',
    desc: '报告、商品图、文案、报表直接产出，标注来源与置信度，可一键导出 —— 不是 demo，是能直接用的成品。',
    icon: <CheckIcon />,
  },
];

export function HowItWorks() {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setInView(true); return; }
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && setInView(true)),
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section className="mx-3 rounded-[28px] bg-white px-3 py-16 sm:mx-6 sm:py-20">
      <div className="max-w-5xl mx-auto px-6">
        <header className="text-center mb-14">
          <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-ink-500">
            <span className="inline-block w-1.5 h-1.5 bg-claude-orange rounded-full" />
            How it works · 三步上手
            <span className="inline-block w-1.5 h-1.5 bg-claude-orange rounded-full" />
          </div>
          <h2 className="text-3xl font-semibold md:text-4xl text-ink-900 mt-4 tracking-tight">
            上手，只要<span className="text-ink-500">一句话</span>
          </h2>
          <p className="mt-5 text-ink-500 text-base">不用学软件、不用切工具 —— 把想做的事说出来，剩下的交给 AI。</p>
        </header>

        <div ref={ref} className="relative grid grid-cols-1 md:grid-cols-3 gap-10 md:gap-6">
          {/* 桌面端贯穿虚线（落在圆心高度，藏在卡片后） */}
          <div
            aria-hidden
            className="hidden md:block absolute left-[16%] right-[16%] top-7 h-px border-t border-dashed border-claude-300/70 -z-0"
          />
          {STEPS.map((s, i) => (
            <div
              key={s.no}
              className={`relative z-10 text-center flex flex-col items-center transition-[opacity,transform] duration-300 ease-out ${
                inView ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-5'
              }`}
              style={{ transitionDelay: `${i * 140}ms` }}
            >
              <div className={`relative w-14 h-14 rounded-[18px] shadow-soft flex items-center justify-center text-ink-900 ${['tone-lavender', 'tone-butter', 'tone-mint'][i]}`}>
                {s.icon}
                <span className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-ink-900 text-white text-[10px] font-medium flex items-center justify-center shadow-soft">
                  {s.no.replace(/^0/, '')}
                </span>
              </div>
              <h3 className="text-lg font-semibold text-ink-900 mt-5">{s.title}</h3>
              <p className="mt-3 text-sm text-ink-600 leading-relaxed max-w-xs">{s.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const ICON = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

function ChatIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <path d="M5 5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" />
      <line x1="8" y1="9.5" x2="16" y2="9.5" />
      <line x1="8" y1="12.5" x2="13" y2="12.5" />
    </svg>
  );
}
function SparkIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <path d="M12 3l1.8 4.4L18 9l-4.2 1.6L12 15l-1.8-4.4L6 9l4.2-1.6L12 3z" />
      <path d="M18.5 14l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" />
    </svg>
  );
}
function CheckIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <path d="M3.5 12.5l5 5 12-12" />
    </svg>
  );
}
