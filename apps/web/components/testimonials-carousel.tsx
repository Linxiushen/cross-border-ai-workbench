'use client';

/**
 * 落地页推荐轮播 —— 5 条卖家口碑 + 抽象肖像。
 *
 * 每条 testimonial 自带 hue(0-360),驱动一个简洁的 SVG 抽象人像
 * (头/发/肩,带品牌色渐变背景圈)。看起来像编辑插画,不是占位图。
 *
 * 想换成真照片?把对应 testimonial 的 image 字段填 '/testimonials/xxx.jpg',
 * 组件会优先使用 image,fallback 才用 SVG 肖像。文件丢进 apps/web/public/testimonials/。
 *
 * 行为:
 *   - 每 5.5s 自动切下一条
 *   - 鼠标悬停暂停(尊重用户阅读节奏)
 *   - 点击下方进度点手动跳
 *   - 切换时淡入,可读性优先,不眩晕
 */

import { useEffect, useState } from 'react';

interface Testimonial {
  name: string;
  role: string;
  quote: string;
  /** 决定 SVG 肖像的色调 */
  hue: number;
  /** 真照片 URL(放进 public/);填了就用,不填用 SVG */
  image?: string;
}

const TESTIMONIALS: Testimonial[] = [
  { name: '滕女士', role: '某家居品牌运营总监',    quote: '一周的选品分析报告,现在午休时间就能出。',           hue: 18 },
  { name: '王先生', role: '深圳跨境工厂老板',      quote: '一张商品图原来外包 30 块,现在几毛钱搞定整套。',     hue: 175 },
  { name: '李女士', role: 'Amazon TOP100 卖家',    quote: '对手新品上架 2 小时内,我就能拿到完整 Listing 对比。', hue: 220 },
  { name: '张先生', role: '多渠道发布团队负责人',  quote: 'Amazon、Shopify、TikTok 三个店一键发布,我们裁了两个外包。', hue: 268 },
  { name: '周女士', role: '跨境新手卖家',          quote: '第一次做 Amazon,Listing 全是 AI 写的,首月就出单了。', hue: 38 },
];

const AUTO_MS = 5500;

function AbstractPortrait({ hue, label }: { hue: number; label: string }) {
  // 用 HSL 取一组协调色:主色、浅色背景、阴影
  const tone = `hsl(${hue} 55% 50%)`;
  const wash = `hsl(${hue} 60% 92%)`;
  const ink = `hsl(${hue} 40% 25%)`;
  return (
    <svg viewBox="0 0 96 96" className="w-24 h-24 drop-shadow-sm" role="img" aria-label={`${label} 头像`}>
      <defs>
        <radialGradient id={`bg-${hue}`} cx="0.5" cy="0.4" r="0.7">
          <stop offset="0%" stopColor={wash} />
          <stop offset="100%" stopColor="#FAF9F5" />
        </radialGradient>
      </defs>
      {/* 背景圆 */}
      <circle cx="48" cy="48" r="46" fill={`url(#bg-${hue})`} stroke={tone} strokeOpacity="0.18" strokeWidth="1" />
      {/* 肩颈(占位人体) */}
      <path d="M22 86 Q48 60 74 86 L74 96 L22 96 Z" fill={tone} opacity="0.55" />
      <path d="M22 86 Q48 60 74 86 L74 96 L22 96 Z" fill={ink} opacity="0.08" />
      {/* 脸 */}
      <circle cx="48" cy="44" r="16" fill="#F8F4EB" stroke={ink} strokeOpacity="0.15" strokeWidth="0.8" />
      {/* 头发(顶部弧 + 两鬓) */}
      <path d="M32 36 Q48 18 64 36 Q66 44 60 42 Q48 36 36 42 Q30 44 32 36 Z" fill={tone} opacity="0.9" />
      {/* 眼睛(细线,克制) */}
      <line x1="42" y1="44" x2="44" y2="44" stroke={ink} strokeWidth="1.4" strokeLinecap="round" />
      <line x1="52" y1="44" x2="54" y2="44" stroke={ink} strokeWidth="1.4" strokeLinecap="round" />
      {/* 嘴角微笑(很轻的曲线) */}
      <path d="M45 52 Q48 54 51 52" fill="none" stroke={ink} strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

export function TestimonialsCarousel() {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const id = setTimeout(() => setI((x) => (x + 1) % TESTIMONIALS.length), AUTO_MS);
    return () => clearTimeout(id);
  }, [i, paused]);

  const t = TESTIMONIALS[i];

  return (
    <section
      className="max-w-3xl mx-auto px-6 py-12 text-center"
      aria-roledescription="carousel"
      aria-label="客户评价"
    >
      {/* 悬停暂停只作用在文案内容上(给阅读留白),不覆盖整段留白与进度点 —— 避免光标随意停留就误暂停。 */}
      <div
        className="material-card min-h-[300px] flex flex-col items-center justify-center rounded-[28px] bg-white p-7 sm:p-10"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        {/* key 一变,整个内容容器重挂载,触发 tsm-fade 动画(在 globals.css 里定义) */}
        <div key={i} className="tsm-fade flex flex-col items-center">
          {t.image ? (
            <img src={t.image} alt={t.name} className="w-24 h-24 rounded-full object-cover ring-1 ring-cream-400" />
          ) : (
            <AbstractPortrait hue={t.hue} label={t.name} />
          )}
          <blockquote className="text-xl font-medium text-ink-800 leading-relaxed mt-6 max-w-2xl">
            “{t.quote}”
          </blockquote>
          <div className="mt-6 text-sm text-ink-500">
            {t.name} · {t.role}
          </div>
        </div>
      </div>

      {/* 进度点 / 手动跳转 —— 活动点是一条自动填充的进度条,直观显示"正在自动轮播"。 */}
      <div className="flex justify-center items-center gap-2 mt-8" role="tablist">
        {TESTIMONIALS.map((_, idx) => {
          const active = idx === i;
          return (
            <button
              key={idx}
              role="tab"
              aria-selected={active}
              aria-label={`查看第 ${idx + 1} 条评价`}
              onClick={() => setI(idx)}
              className={`h-1.5 rounded-full overflow-hidden transition-all duration-300 ${
                active ? 'w-8 bg-ink-200' : 'w-1.5 bg-ink-200 hover:bg-ink-300'
              }`}
            >
              {active && (
                <span
                  key={i}
                  className="tsm-progress block h-full w-full rounded-full bg-claude-orange"
                  style={{ animationDuration: `${AUTO_MS}ms`, animationPlayState: paused ? 'paused' : 'running' }}
                />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
