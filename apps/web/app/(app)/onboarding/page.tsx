'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { toast } from '@/components/ui/toast';
import { request } from '@/lib/api';

/**
 * 5 步首跑向导。路由：/onboarding
 *
 * 步骤：
 *   1) 设置品牌（链接到 /settings/branding）
 *   2) 连接店铺集成（/settings/integrations）
 *   3) 邀请团队（/settings/admin）
 *   4) 第一次 AI 对话（/chat）
 *   5) 完成
 *
 * UI 约定：
 *   - cream/ink/claude-orange token；font-serif；shadow-soft；
 *   - 顶部进度条，左侧步骤侧栏，右侧详情卡片；
 *   - 每一步可以「跳过本步」或「我已完成」；最后一步是「完成入门」CTA。
 */

// ─── types ────────────────────────────────────────────────────────────

interface ChecklistItem {
  step: number;
  id: string;
  title: string;
  description: string;
  done: boolean;
  cta: { label: string; href: string };
}
interface ChecklistResponse {
  items: ChecklistItem[];
  doneCount: number;
  totalSteps: number;
  progressPercent: number;
  isComplete: boolean;
}
interface WizardState {
  currentStep: number;
  completedSteps: number[];
  isComplete: boolean;
  progressPercent: number;
  totalSteps: number;
}

// ─── API helpers ──────────────────────────────────────────────────────

function getState() {
  return request<WizardState>('/onboarding/state');
}
function getChecklist() {
  return request<ChecklistResponse>('/onboarding/checklist');
}
function advance(step: number) {
  return request<WizardState>('/onboarding/advance', {
    method: 'POST',
    body: JSON.stringify({ step }),
  });
}
function completeWizard() {
  return request<WizardState>('/onboarding/complete', { method: 'POST' });
}

// ─── page ─────────────────────────────────────────────────────────────

export default function OnboardingPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OnboardingInner />
    </Suspense>
  );
}

function OnboardingInner() {
  const router = useRouter();
  const [state, setState] = useState<WizardState | null>(null);
  const [checklist, setChecklist] = useState<ChecklistResponse | null>(null);
  const [active, setActive] = useState<number>(1);
  const [busy, setBusy] = useState(false);

  // 首次加载：拉 state + checklist；把 active 同步到 currentStep。
  useEffect(() => {
    let alive = true;
    Promise.all([getState(), getChecklist()])
      .then(([s, c]) => {
        if (!alive) return;
        setState(s);
        setChecklist(c);
        setActive(Math.min(s.currentStep, s.totalSteps));
      })
      .catch(() => toast.error('加载入门向导失败'));
    return () => {
      alive = false;
    };
  }, []);

  const items = checklist?.items ?? [];
  const current = useMemo(() => items.find((i) => i.step === active), [items, active]);
  const percent = checklist?.progressPercent ?? 0;
  const totalSteps = checklist?.totalSteps ?? 5;

  async function refresh() {
    const [s, c] = await Promise.all([getState(), getChecklist()]);
    setState(s);
    setChecklist(c);
  }

  async function handleAdvance(step: number) {
    setBusy(true);
    try {
      await advance(step);
      await refresh();
      toast.success(`已完成第 ${step} 步`);
      if (step < totalSteps) setActive(step + 1);
    } catch (e: any) {
      toast.error(e?.message ?? '推进失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleSkip(step: number) {
    // 跳过 = 只移动 active，不改后端状态；后端在用户真正完成对应行为时再翻 flag。
    if (step < totalSteps) {
      setActive(step + 1);
      toast.info('已跳过本步');
    }
  }

  async function handleComplete() {
    setBusy(true);
    try {
      await completeWizard();
      toast.success('恭喜，入门完成');
      router.push('/dashboard');
    } catch (e: any) {
      toast.error(e?.message ?? '完成失败');
    } finally {
      setBusy(false);
    }
  }

  if (!state || !checklist) return <PageSkeleton />;

  // 如果已经完成，给一个"已完成"提示卡，仍允许用户回看。
  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      <header className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow text-claude-orange font-medium">
          Onboarding · 入门向导
        </div>
        <h1 className="mt-2 font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 leading-tight font-semibold">
          5 步走完，激活你的 Neptune 工作台
        </h1>
        <p className="mt-2 text-sm text-ink-600">
          每一步都可以跳过；随时可以回到这里继续。
        </p>
      </header>

      <ProgressBar percent={percent} doneCount={checklist.doneCount} total={totalSteps} />

      {state.isComplete && (
        <div
          role="status"
          className="mt-6 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-5 py-3 text-sm"
        >
          你已经完成了入门 · <Link href="/dashboard" className="underline">回 Dashboard</Link>
        </div>
      )}

      <div className="mt-8 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-6">
        <StepSidebar items={items} active={active} onPick={setActive} />
        <div>
          {current ? (
            <StepCard
              item={current}
              busy={busy}
              isLast={current.step === totalSteps}
              onAdvance={() => handleAdvance(current.step)}
              onSkip={() => handleSkip(current.step)}
              onComplete={handleComplete}
            />
          ) : (
            <div className="text-ink-500 text-sm">未知步骤</div>
          )}
        </div>
      </div>
    </main>
  );
}

// ─── sub-components ───────────────────────────────────────────────────

function ProgressBar({ percent, doneCount, total }: { percent: number; doneCount: number; total: number }) {
  return (
    <div className="bg-white border border-cream-400/60 rounded-xl px-5 py-4 shadow-soft">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-ink-500">
          {doneCount} / {total} 步完成 · {percent}%
        </span>
        <span className="text-[11px] uppercase tracking-eyebrow text-ink-400">进度</span>
      </div>
      <div className="w-full bg-cream-200 rounded-full h-2 overflow-hidden">
        <div
          className="h-full bg-claude-orange transition-all duration-500"
          style={{ width: `${percent}%` }}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          role="progressbar"
        />
      </div>
    </div>
  );
}

function StepSidebar({
  items,
  active,
  onPick,
}: {
  items: ChecklistItem[];
  active: number;
  onPick: (s: number) => void;
}) {
  return (
    <aside className="bg-white border border-cream-400/60 rounded-xl p-3 shadow-soft self-start">
      <ul className="space-y-1">
        {items.map((it) => {
          const isActive = it.step === active;
          return (
            <li key={it.step}>
              <button
                onClick={() => onPick(it.step)}
                className={[
                  'w-full text-left flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors',
                  isActive
                    ? 'bg-claude-50 border border-claude-200'
                    : 'hover:bg-cream-100 border border-transparent',
                ].join(' ')}
              >
                <StepBadge step={it.step} done={it.done} active={isActive} />
                <div className="flex-1 min-w-0">
                  <div
                    className={[
                      'text-sm leading-tight truncate',
                      it.done ? 'text-ink-500 line-through' : 'text-ink-900',
                    ].join(' ')}
                  >
                    {it.title}
                  </div>
                  <div className="text-[11px] text-ink-500 truncate">{it.description}</div>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

function StepBadge({ step, done, active }: { step: number; done: boolean; active: boolean }) {
  if (done) {
    return (
      <span className="inline-flex w-6 h-6 rounded-full bg-emerald-500 text-white items-center justify-center text-[11px]">
        ✓
      </span>
    );
  }
  return (
    <span
      className={[
        'inline-flex w-6 h-6 rounded-full items-center justify-center text-[11px] font-medium',
        active
          ? 'bg-claude-orange text-white'
          : 'border-2 border-cream-400 bg-white text-ink-500',
      ].join(' ')}
    >
      {step}
    </span>
  );
}

function StepCard({
  item,
  busy,
  isLast,
  onAdvance,
  onSkip,
  onComplete,
}: {
  item: ChecklistItem;
  busy: boolean;
  isLast: boolean;
  onAdvance: () => void;
  onSkip: () => void;
  onComplete: () => void;
}) {
  return (
    <article className="bg-white border border-cream-400/60 rounded-2xl p-6 sm:p-8 shadow-soft">
      <div className="text-[11px] uppercase tracking-eyebrow text-claude-orange font-medium">
        第 {item.step} 步
      </div>
      <h2 className="mt-2 font-serif text-2xl text-ink-900 leading-tight">{item.title}</h2>
      <p className="mt-3 text-sm text-ink-600 leading-relaxed">{item.description}</p>

      <StepBody step={item.step} />

      <div className="mt-8 flex flex-wrap items-center gap-3">
        {item.cta && (
          <Link
            href={item.cta.href}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm rounded-lg
                       bg-claude-orange text-white shadow-soft
                       hover:bg-claude-600 hover:-translate-y-[1px] transition-all"
          >
            {item.cta.label}
            <span aria-hidden>→</span>
          </Link>
        )}

        {!isLast ? (
          <button
            disabled={busy}
            onClick={onAdvance}
            className="px-4 py-2 text-sm rounded-lg bg-white border border-cream-400 text-ink-700
                       hover:border-ink-400 hover:bg-cream-50 transition-colors disabled:opacity-50"
          >
            {item.done ? '已完成 · 进入下一步' : '我已完成本步'}
          </button>
        ) : (
          <button
            disabled={busy}
            onClick={onComplete}
            className="px-4 py-2 text-sm rounded-lg bg-emerald-600 text-white shadow-soft
                       hover:bg-emerald-700 transition-all disabled:opacity-50"
          >
            完成入门 · 去 Dashboard
          </button>
        )}

        {!isLast && (
          <button
            disabled={busy}
            onClick={onSkip}
            className="px-3 py-2 text-xs text-ink-500 hover:text-ink-900 transition-colors disabled:opacity-50"
          >
            跳过本步
          </button>
        )}
      </div>
    </article>
  );
}

/**
 * 每个步骤的"说明区" —— 用一组 bullet 解释这一步做什么、做完后有什么好处。
 * 故意写成 switch，避免引入额外配置文件。
 */
function StepBody({ step }: { step: number }) {
  const bullets: string[] = (() => {
    switch (step) {
      case 1:
        return [
          '上传品牌 logo，工作台 / 邮件 / 报表会自动套用',
          '挑选品牌主色，自动渲染到按钮、图表、链接',
          '如果你有自定义域名，可在品牌设置里绑定（白标）',
        ];
      case 2:
        return [
          '绑定 Amazon Seller Central / TikTok Shop 店铺账号',
          '授权后 Agent 能读真实库存、订单、广告数据',
          '后续报表 / 自动化 / 选品都基于真实店铺数据',
        ];
      case 3:
        return [
          '把同事邀请进 workspace，共享对话、记忆、报表',
          '支持按角色分配权限（admin / editor / viewer）',
          '团队成员越多越快摊薄学习成本',
        ];
      case 4:
        return [
          '在 Chat 里给 Neptune Agent 提一个真实问题',
          '试试："分析我的店铺上月销售趋势"',
          '或："用爆款规律帮我找 3 个无线耳机新品"',
        ];
      case 5:
        return [
          '所有步骤完成 —— 入门标记会从仪表盘移除',
          '后续你可以随时回到 /onboarding 查看清单',
          '现在去 Dashboard 开始你的 Neptune 之旅',
        ];
      default:
        return [];
    }
  })();

  if (bullets.length === 0) return null;

  return (
    <ul className="mt-6 space-y-2.5">
      {bullets.map((b, i) => (
        <li key={i} className="flex items-start gap-2.5 text-sm text-ink-700">
          <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-claude-orange flex-shrink-0" />
          <span className="leading-relaxed">{b}</span>
        </li>
      ))}
    </ul>
  );
}

function PageSkeleton() {
  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      <div className="h-7 w-48 bg-cream-200 rounded animate-pulse mb-3" />
      <div className="h-9 w-2/3 bg-cream-200 rounded animate-pulse mb-8" />
      <div className="h-16 w-full bg-cream-200 rounded-xl animate-pulse" />
      <div className="mt-8 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-6">
        <div className="h-72 bg-cream-200 rounded-xl animate-pulse" />
        <div className="h-72 bg-cream-200 rounded-2xl animate-pulse" />
      </div>
    </main>
  );
}
