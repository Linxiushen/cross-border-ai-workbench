'use client';

/**
 * 定价页 —— 与后端套餐目录(Free / Pro / Team)一致，外加 Enterprise(联系销售)。
 * 月付/年付切换(年付约 8 折)；保留品牌色；含积分说明与常见问题。
 */

import { useState } from 'react';
import Link from 'next/link';
import { MarketingHeader, MarketingFooter } from '@/components/marketing-chrome';

interface Plan {
  code: string;
  name: string;
  zh: string;
  monthlyUsd: number; // 0 = 免费, -1 = 定制
  credits: string;
  blurb: string;
  features: string[];
  cta: { label: string; href: string };
  recommended?: boolean;
}

const PLANS: Plan[] = [
  {
    code: 'free',
    name: 'Free',
    zh: '免费版',
    monthlyUsd: 0,
    credits: '1,000 积分 / 月',
    blurb: '个人卖家上手，零成本体验全部核心能力。',
    features: ['1 个席位', '每天 5 张 AI 出图', '每月 50 次 Agent 任务', '全部 77 个工具可用', '社区支持'],
    cta: { label: '免费开始', href: '/register' },
  },
  {
    code: 'pro',
    name: 'Pro',
    zh: '专业版',
    monthlyUsd: 49,
    credits: '50,000 积分 / 月',
    blurb: '认真做跨境的卖家与小团队，日常生产力主力档。',
    features: ['3 个席位', '每天 100 张 AI 出图', '每月 2,000 次 Agent 任务', '品类调研 · 浏览器自动化', '外部 MCP / 自定义工具', '优先支持'],
    cta: { label: '开始 14 天试用', href: '/register' },
    recommended: true,
  },
  {
    code: 'team',
    name: 'Team',
    zh: '团队版',
    monthlyUsd: 199,
    credits: '250,000 积分 / 月',
    blurb: '多店多人协作团队，量大、要协作、要管控。',
    features: ['10 个席位', '每天 500 张 AI 出图', '每月 10,000 次 Agent 任务', '工作流协作 · 审批中心', 'SSO 单点登录', '专属支持'],
    cta: { label: '开始 14 天试用', href: '/register' },
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    zh: '企业版',
    monthlyUsd: -1,
    credits: '按需 · 不限额',
    blurb: '大体量 / 合规要求高的企业，要私有化与 SLA。',
    features: ['不限席位', '私有部署 / BYOK', '专属模型与限额', '审计 · 合规 · DSAR', '99.9% SLA', '专属客户成功'],
    cta: { label: '联系销售', href: '/contact' },
  },
];

export default function PricingPage() {
  const [yearly, setYearly] = useState(false);

  return (
    <main className="min-h-screen bg-cream-100">
      <MarketingHeader active="pricing" />

      <section className="max-w-6xl mx-auto px-6 pt-16 pb-10 text-center">
        <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-ink-500">
          <span className="inline-block w-1.5 h-1.5 bg-claude-orange rounded-full" />
          Pricing · 定价
          <span className="inline-block w-1.5 h-1.5 bg-claude-orange rounded-full" />
        </div>
        <h1 className="font-serif text-4xl md:text-5xl text-ink-900 mt-4 tracking-tightish">
          按用量付费，<span className="text-claude-600">从免费开始</span>
        </h1>
        <p className="mt-5 text-ink-500 max-w-2xl mx-auto">
          所有套餐都能用到全部 77 个工具与能力 —— 差别只在席位、额度与支持。注册即送 5,000 积分，不需要信用卡。
        </p>

        {/* 月付/年付切换 */}
        <div className="mt-8 inline-flex items-center gap-1 p-1 rounded-full bg-white border border-cream-400 shadow-soft text-sm">
          <button
            onClick={() => setYearly(false)}
            className={`px-4 py-1.5 rounded-full transition-colors ${!yearly ? 'bg-ink-900 text-cream-50' : 'text-ink-600 hover:text-ink-900'}`}
          >
            月付
          </button>
          <button
            onClick={() => setYearly(true)}
            className={`px-4 py-1.5 rounded-full transition-colors inline-flex items-center gap-1.5 ${yearly ? 'bg-ink-900 text-cream-50' : 'text-ink-600 hover:text-ink-900'}`}
          >
            年付
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${yearly ? 'bg-claude-500 text-white' : 'bg-claude-50 text-claude-700'}`}>省 20%</span>
          </button>
        </div>
      </section>

      {/* 套餐卡 */}
      <section className="max-w-6xl mx-auto px-6 pb-8">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5 items-stretch">
          {PLANS.map((p) => (
            <PlanCard key={p.code} plan={p} yearly={yearly} />
          ))}
        </div>
      </section>

      {/* 积分说明 */}
      <section className="max-w-3xl mx-auto px-6 py-10 text-center">
        <div className="rounded-2xl border border-cream-400/70 bg-white p-6">
          <div className="text-[11px] uppercase tracking-eyebrow text-claude-orange font-medium mb-2">积分怎么算</div>
          <p className="text-sm text-ink-600 leading-relaxed">
            一次对话、一张图、一次工具调用按实际消耗的积分计费，纯计算类工具几乎不耗积分。
            额度用完可单独充值，余额不清零。AI 永远只在 tool_result 里有据可查的数字上作答，<span className="text-ink-800 font-medium">不编数</span>。
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section className="max-w-3xl mx-auto px-6 pb-16">
        <h2 className="font-serif text-2xl text-ink-900 text-center mb-6">常见问题</h2>
        <div className="space-y-3">
          {FAQ.map((f) => (
            <details key={f.q} className="group bg-white border border-cream-400/70 rounded-xl px-5 py-4">
              <summary className="cursor-pointer list-none flex items-center justify-between text-sm font-medium text-ink-900">
                {f.q}
                <span className="text-ink-400 transition-transform group-open:rotate-45 text-lg leading-none">+</span>
              </summary>
              <p className="mt-3 text-sm text-ink-600 leading-relaxed">{f.a}</p>
            </details>
          ))}
        </div>
        <div className="mt-10 text-center">
          <Link href="/register" className="inline-flex items-center gap-2 px-7 py-3 rounded-lg font-medium bg-ink-900 text-cream-50 shadow-lift hover:bg-ink-800 hover:-translate-y-[1px] transition-all">
            免费开始 · 送 5000 积分
          </Link>
          <div className="mt-3 text-xs text-ink-400">不需要信用卡 · 30 秒注册</div>
        </div>
      </section>

      <MarketingFooter />
    </main>
  );
}

function PlanCard({ plan, yearly }: { plan: Plan; yearly: boolean }) {
  const free = plan.monthlyUsd === 0;
  const custom = plan.monthlyUsd === -1;
  const monthly = plan.monthlyUsd;
  const shownPrice = yearly ? Math.round(monthly * 0.8) : monthly;

  return (
    <div
      className={`relative flex flex-col rounded-2xl border p-6 transition-all duration-200 ${
        plan.recommended
          ? 'border-claude-300 bg-gradient-to-b from-white to-claude-50/40 shadow-lift'
          : 'border-cream-400/70 bg-white shadow-soft hover:border-claude-200 hover:-translate-y-0.5'
      }`}
    >
      {plan.recommended && (
        <span className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-claude-orange text-white text-[11px] font-medium shadow-soft">
          最受欢迎
        </span>
      )}
      <div className="flex items-baseline justify-between">
        <div>
          <div className="font-serif text-xl text-ink-900">{plan.zh}</div>
          <div className="text-[11px] uppercase tracking-eyebrow text-ink-400">{plan.name}</div>
        </div>
      </div>

      <div className="mt-4 min-h-[56px]">
        {custom ? (
          <div className="font-serif text-3xl text-ink-900">定制</div>
        ) : (
          <div className="flex items-end gap-1">
            <span className="font-serif text-4xl text-ink-900 tracking-tightish">${shownPrice}</span>
            <span className="pb-1.5 text-sm text-ink-500">/ {free ? '永久免费' : '月'}</span>
          </div>
        )}
        {!free && !custom && (
          <div className="text-[11px] text-ink-400 mt-0.5">{yearly ? '按年付折算 · 年省 20%' : '年付更省'}</div>
        )}
      </div>

      <div className="mt-1 text-sm text-claude-700 font-medium">{plan.credits}</div>
      <p className="mt-2 text-xs text-ink-500 leading-relaxed min-h-[36px]">{plan.blurb}</p>

      <Link
        href={plan.cta.href}
        className={`mt-5 inline-flex items-center justify-center px-4 py-2.5 rounded-lg text-sm font-medium transition-all duration-150 ${
          plan.recommended
            ? 'bg-claude-orange text-white shadow-soft hover:bg-claude-600 hover:-translate-y-[1px]'
            : 'bg-white border border-cream-400 text-ink-800 hover:border-ink-400 hover:bg-cream-50'
        }`}
      >
        {plan.cta.label}
      </Link>

      <ul className="mt-6 space-y-2.5 border-t border-cream-300 pt-5">
        {plan.features.map((f) => (
          <li key={f} className="flex items-start gap-2 text-sm text-ink-700">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="rgb(204,120,92)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0" aria-hidden>
              <polyline points="20 6 9 17 4 12" />
            </svg>
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

const FAQ = [
  { q: '积分会过期吗？', a: '套餐内的月度额度按自然月重置；单独充值的积分余额不清零，长期有效。' },
  { q: '可以随时升级或降级吗？', a: '可以。在「设置 · 订阅」里随时切换，按当前周期剩余时间比例计费，立即生效。' },
  { q: '免费版有什么限制？', a: '免费版同样能用到全部 77 个工具与能力，只是席位、出图与 Agent 次数有额度上限，适合上手与轻量使用。' },
  { q: '支持私有部署 / 自带模型吗？', a: '企业版支持私有部署与 BYOK（自带 Anthropic / OpenAI / DeepSeek 等密钥），数据不出你的边界。' },
  { q: '怎么保证数据不被乱用、不编造？', a: '运行时遵循「数据可信度协议」：AI 只在工具返回的真实数据上作答，并标注来源与置信度；危险动作（发布 / 发邮件 / 大额扣费）走人工审批。' },
];
