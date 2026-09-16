'use client';

/**
 * 落地页「能力总览」—— 专业、有数据、有动效的能力展示。
 *
 * 设计（全部在既有品牌色内：cream / ink / claude）：
 *   - 进入视口才触发动效（IntersectionObserver），尊重 prefers-reduced-motion。
 *   - 两张「旗舰」大卡：数字 count-up + 工具芯片错峰浮现 / 迷你柱状图逐根升起。
 *   - 六张能力卡：图标 + 指标徽章 + 错峰淡入上移 + hover 抬升/橙线滑出。
 *   - 每张卡都带一个真实指标（不是空话），凸显平台深度。
 */

import { useEffect, useRef, useState } from 'react';

// ─────────────────────────── 视口可见性 hook ───────────────────────────
function useInView<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { setInView(true); return; }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && setInView(true)),
      { threshold: 0.25 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, inView];
}

// ─────────────────────────── 数字 count-up ───────────────────────────
function CountUp({ to, inView, prefix = '', suffix = '', duration = 1200 }: {
  to: number; inView: boolean; prefix?: string; suffix?: string; duration?: number;
}) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!inView) return;
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setN(Math.round(to * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, to, duration]);
  return <span className="tabular-nums">{prefix}{n.toLocaleString()}{suffix}</span>;
}

// ─────────────────────────── 能力卡数据 ───────────────────────────
interface Capability {
  category: string;
  title: string;
  desc: string;
  metric: string;
  icon: React.ReactNode;
}

const CAPS: Capability[] = [
  {
    category: '浏览器自动化',
    title: 'Computer-use 网页操作',
    desc: 'AI 实时操作浏览器帮你查竞品 / 填表单 / 抓公开数据，画面直播给你看。',
    metric: '实时画面直播',
    icon: <BrowserIcon />,
  },
  {
    category: '视觉生成',
    title: 'AI 作图 + 视频',
    desc: '通义万相驱动，商品图 / 模特图 / A+ 图 / 短视频，5 分钟一整套。',
    metric: '15+ 出图能力',
    icon: <ImageIcon />,
  },
  {
    category: '数据洞察',
    title: '竞品评论挖掘',
    desc: '一次吃下整页差评，痛点与卖点秒级摘要，反推你的差异化卖点。',
    metric: '5,000 条 / 次',
    icon: <ChartIcon />,
  },
  {
    category: '专业计算',
    title: '35+ 跨境计算工具',
    desc: 'FBA 利润 / ACOS / 补货点 / 定价 / 落地成本…确定性计算，绝不编数。',
    metric: '35+ 计算器',
    icon: <CalcIcon />,
  },
  {
    category: '连接一切',
    title: '外部 MCP · 自定义工具 · SSH',
    desc: '把第三方 MCP 服务器、你自己的 HTTP 接口、甚至远程服务器都接进对话。',
    metric: 'MCP · SSH · HTTP',
    icon: <PlugIcon />,
  },
  {
    category: '自动化',
    title: '7×24 自动运营',
    desc: '工作流引擎：定时巡检店铺、广告异常告警、自动生成日报周报。',
    metric: '7×24 无人值守',
    icon: <ClockIcon />,
  },
];

const FLAGSHIP_TOOLS = ['选品调研', 'AI 作图', 'Listing 生成', '广告诊断', '评论挖掘', '联网搜索', '利润测算', '工作流'];
const TREND_BARS = [38, 52, 47, 64, 71, 60, 83, 92];

export function FeaturesGrid() {
  const [ref, inView] = useInView<HTMLDivElement>();

  return (
    <section className="relative isolate py-24">
      {/* 极淡的橙色点阵纹理底图 */}
      <div
        aria-hidden
        className="absolute inset-0 -z-10 opacity-50"
        style={{ backgroundImage: 'radial-gradient(circle, rgba(204,120,92,0.08) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
      />

      <div ref={ref} className="max-w-6xl mx-auto px-6">
        {/* 章节标题 */}
        <header className="text-center mb-14">
          <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-ink-500">
            <span className="inline-block w-1.5 h-1.5 bg-claude-orange rounded-full" />
            Capabilities · 能力总览
            <span className="inline-block w-1.5 h-1.5 bg-claude-orange rounded-full" />
          </div>
          <h2 className="font-serif text-4xl md:text-5xl text-ink-900 mt-4 tracking-tight">
            把整个跨境运营，<span className="text-claude-600">收进一个对话框</span>
          </h2>
          <div className="w-12 h-px bg-claude-orange mx-auto mt-6" />
          <p className="mt-6 text-ink-500 text-base max-w-2xl mx-auto">
            从选品到上架、从作图到投放、从数据到自动化 —— 一个入口，背后是一整套专业能力。
          </p>
        </header>

        {/* ── 旗舰双卡 ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-5">
          {/* 旗舰 1：一个对话框替代整套工具 */}
          <article
            className={`relative overflow-hidden rounded-2xl border border-claude-200 bg-gradient-to-br from-white to-claude-50/50 p-7 shadow-soft transition-all duration-700 ${inView ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
          >
            <div className="text-[10px] uppercase tracking-[0.16em] text-claude-orange font-medium">核心 · 智能体</div>
            <div className="mt-3 flex items-end gap-3">
              <div className="font-serif text-6xl leading-none text-ink-900">
                <CountUp to={77} inView={inView} />
              </div>
              <div className="pb-1.5 text-sm text-ink-500">个内置 AI 工具<br />一个对话框直接调用</div>
            </div>
            <h3 className="font-serif text-2xl text-ink-900 mt-5">一句话，替代一整套运营工具</h3>
            <p className="mt-2 text-sm text-ink-600 leading-relaxed">
              自然语言直接驱动：联网搜索、视觉理解、自动规划多步骤、调工具、出结果 —— 不用在 30 个软件之间来回切。
            </p>
            <div className="mt-5 flex flex-wrap gap-1.5">
              {FLAGSHIP_TOOLS.map((t, idx) => (
                <span
                  key={t}
                  className={`px-2.5 py-1 rounded-full text-[11px] bg-white border border-cream-400 text-ink-600 transition-all duration-500 ${inView ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
                  style={{ transitionDelay: `${300 + idx * 70}ms` }}
                >
                  {t}
                </span>
              ))}
              <span className="px-2.5 py-1 rounded-full text-[11px] bg-claude-50 border border-claude-200 text-claude-700">+ 更多</span>
            </div>
          </article>

          {/* 旗舰 2：品类调研 Agent + 迷你柱状图 */}
          <article
            className={`relative overflow-hidden rounded-2xl border border-cream-400/70 bg-white p-7 shadow-soft transition-all duration-700 delay-100 ${inView ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
          >
            <div className="text-[10px] uppercase tracking-[0.16em] text-claude-orange font-medium">旗舰 · 市场调研 Agent</div>
            <h3 className="font-serif text-2xl text-ink-900 mt-3">AI 品类调研</h3>
            <p className="mt-2 text-sm text-ink-600 leading-relaxed">
              采集 TOP ASIN → 富化物理属性标签 → 确定性聚合，自动出月度趋势、品牌集中度、新品占比、竞品份额报告。
            </p>
            {/* 迷你柱状图：逐根升起 */}
            <div className="mt-6 flex items-end gap-1.5 h-24" aria-hidden>
              {TREND_BARS.map((h, idx) => (
                <div
                  key={idx}
                  className="flex-1 rounded-t bg-gradient-to-t from-claude-300 to-claude-orange origin-bottom transition-transform duration-700 ease-out"
                  style={{ height: `${h}%`, transform: inView ? 'scaleY(1)' : 'scaleY(0)', transitionDelay: `${200 + idx * 80}ms` }}
                />
              ))}
            </div>
            <div className="mt-4 flex items-center gap-4 text-xs text-ink-500">
              <span><span className="font-serif text-lg text-ink-900"><CountUp to={24} inView={inView} /></span> 个月趋势</span>
              <span className="text-cream-500">·</span>
              <span>多平台数据源</span>
              <span className="text-cream-500">·</span>
              <span className="text-claude-700">可溯源 · 不编数</span>
            </div>
          </article>
        </div>

        {/* ── 六张能力卡 ── */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {CAPS.map((c, idx) => (
            <article
              key={c.title}
              className={`group relative bg-white border border-cream-400/60 rounded-xl p-7 overflow-hidden transition-all duration-500 ease-out hover:border-claude-300 hover:-translate-y-1 hover:shadow-soft ${inView ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-5'}`}
              style={{ transitionDelay: `${idx * 90}ms` }}
            >
              <div className="flex items-start justify-between">
                <div className="w-11 h-11 rounded-lg bg-claude-50 text-claude-orange flex items-center justify-center transition-transform duration-300 group-hover:scale-110 group-hover:shadow-soft">
                  {c.icon}
                </div>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-cream-100 border border-cream-300 text-ink-500 font-medium">{c.metric}</span>
              </div>
              <div className="mt-5">
                <div className="text-[10px] uppercase tracking-[0.16em] text-claude-orange font-medium">{c.category}</div>
                <h3 className="font-serif text-xl text-ink-900 mt-2 leading-snug">{c.title}</h3>
                <p className="mt-3 text-sm text-ink-600 leading-relaxed">{c.desc}</p>
              </div>
              <div aria-hidden className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 ease-out" />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

// ─── 单色描线图标(stroke 1.6,品牌橙) ───────────────────
const ICON = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

function BrowserIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 8h18" />
      <circle cx="5.6" cy="6" r="0.5" fill="currentColor" />
      <circle cx="7.4" cy="6" r="0.5" fill="currentColor" />
      <path d="M8 13l3 2-3 2" />
      <line x1="13" y1="17" x2="16" y2="17" />
    </svg>
  );
}
function ImageIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <rect x="3" y="5" width="15" height="13" rx="2" />
      <circle cx="8" cy="10" r="1.3" />
      <path d="M3.5 17 L9 12 L14 17" />
      <path d="M19.5 4.5 L19.5 7 M18.25 5.75 L20.75 5.75" />
    </svg>
  );
}
function ChartIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <line x1="4" y1="20" x2="20" y2="20" />
      <rect x="6" y="14" width="2.8" height="6" rx="0.4" />
      <rect x="10.6" y="9" width="2.8" height="11" rx="0.4" />
      <rect x="15.2" y="5" width="2.8" height="15" rx="0.4" />
    </svg>
  );
}
function CalcIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <line x1="8" y1="7" x2="16" y2="7" />
      <line x1="8.5" y1="11" x2="8.5" y2="11" /><line x1="12" y1="11" x2="12" y2="11" /><line x1="15.5" y1="11" x2="15.5" y2="11" />
      <line x1="8.5" y1="14" x2="8.5" y2="14" /><line x1="12" y1="14" x2="12" y2="14" /><line x1="15.5" y1="14" x2="15.5" y2="17" />
      <line x1="8.5" y1="17" x2="12" y2="17" />
    </svg>
  );
}
function PlugIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <path d="M9 3v5M15 3v5" />
      <path d="M6 8h12v3a6 6 0 0 1-12 0z" />
      <path d="M12 17v4" />
    </svg>
  );
}
function ClockIcon() {
  return (
    <svg {...ICON} aria-hidden>
      <circle cx="12" cy="12" r="6" />
      <path d="M12 9 L12 12 L14 13.5" />
      <path d="M20 12 A8 8 0 0 1 4 12" strokeDasharray="2 2" opacity="0.5" />
      <path d="M19.5 9.5 L20 12 L17.5 12" />
    </svg>
  );
}
