'use client';

/**
 * /settings/subscription —— 自助订阅管理页 (Stream A: Stripe self-serve)
 *
 * 区块:
 *   1. Header           —— 标题 + Stripe-未配置 callout (mock 模式横幅)
 *   2. CurrentPlanCard  —— 当前套餐 + 续费倒计时徽章 + 升降/取消按钮
 *   3. PlanGrid         —— 3 列套餐选择 (月/年切换;推荐标记;特性列表)
 *   4. InvoicesTable    —— 账单历史 (status pill / 金额对齐 / 下载链接)
 *   5. PaymentMethodCard —— 支付方式 (Visa/MC 视觉 / last4 / 过期月份)
 *   6. CancelModal      —— 取消挽留弹窗 (原因下拉 + 自由文本 + 二次确认)
 *
 * 与既有 /settings/billing 区别:
 *   - /settings/billing  = 充值积分 + 套餐选择购买入口 (一次性 + 订阅混合)
 *   - /settings/subscription = 已订阅用户管理 / 升降 / 取消 / 看账单
 *
 * Stripe 缺 key 时,后端会返回 mock 数据并标注 stripeMode='mock';
 * 前端展示橙色横幅 "Stripe 未配置 - 当前为演示模式",
 * 升降 / 取消按钮仍可点击 (后端落地到本地表,不会真扣款)。
 */

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { request } from '@/lib/api';
import { toast } from '@/components/ui/toast';

// ─────────────────────────────────────────────────────────────
// Types (与 self-serve.service.ts 的 DTOs 对齐)
// ─────────────────────────────────────────────────────────────

interface CurrentSubscriptionDto {
  plan: {
    code: string;
    name: string;
    priceUsdCents: number;
    billingCycle: 'monthly' | 'yearly';
    creditsIncluded: number;
    features: Record<string, unknown>;
  } | null;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';
  renewalAt: string | null;
  cancelAt: string | null;
  trialEnd: string | null;
  seats: number;
  cancelAtPeriodEnd: boolean;
  stripeMode: 'live' | 'mock';
  message: string | null;
}

interface PlanCatalogDto {
  code: string;
  name: string;
  priceUsdCents: number;
  billingCycle: 'monthly' | 'yearly';
  creditsIncluded: number;
  features: Record<string, unknown>;
  recommended: boolean;
  source: 'catalog' | 'billing-plan' | 'mock';
}

interface InvoiceDto {
  id: string;
  number: string;
  amountCents: number;
  currency: string;
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  hostedUrl: string | null;
  pdfUrl: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
  paidAt: string | null;
  mock: boolean;
}

interface PaymentMethodDto {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
  mock: boolean;
}

interface CancelReasonDto {
  value: string;
  label: string;
  followup: string;
}

// ─────────────────────────────────────────────────────────────
// 小工具
// ─────────────────────────────────────────────────────────────

function fmtUsd(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: (currency ?? 'usd').toUpperCase(),
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format((cents ?? 0) / 100);
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
}

function daysBetween(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / (24 * 3600_000)));
}

function brandLogo(brand: string): string {
  // 简易品牌 emoji 标 —— 真实生产可换 SVG;此处仅 self-serve 占位
  const b = (brand ?? '').toLowerCase();
  if (b === 'visa') return 'VISA';
  if (b === 'mastercard') return 'MC';
  if (b === 'amex') return 'AMEX';
  if (b === 'discover') return 'DISC';
  return brand?.toUpperCase() || 'CARD';
}

const STATUS_LABEL: Record<string, { label: string; tone: string }> = {
  active: { label: '活跃', tone: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  trialing: { label: '试用中', tone: 'bg-sky-100 text-sky-700 border-sky-200' },
  past_due: { label: '逾期', tone: 'bg-amber-100 text-amber-800 border-amber-300' },
  canceled: { label: '已取消', tone: 'bg-cream-200 text-ink-600 border-cream-400' },
  none: { label: '未订阅', tone: 'bg-cream-200 text-ink-500 border-cream-400' },
};

const INVOICE_STATUS_LABEL: Record<string, { label: string; tone: string }> = {
  paid: { label: '已支付', tone: 'bg-emerald-100 text-emerald-700' },
  open: { label: '未支付', tone: 'bg-amber-100 text-amber-700' },
  draft: { label: '草稿', tone: 'bg-cream-200 text-ink-500' },
  void: { label: '作废', tone: 'bg-cream-300 text-ink-600 line-through' },
  uncollectible: { label: '无法收款', tone: 'bg-red-100 text-red-700' },
};

// ─────────────────────────────────────────────────────────────
// API 包装 —— 本页专用,避免污染 lib/api-ext.ts (其它流也在改)
// ─────────────────────────────────────────────────────────────

const subApi = {
  current: () => request<CurrentSubscriptionDto>('/billing/subscription/current'),
  plans: () => request<PlanCatalogDto[]>('/billing/subscription/plans'),
  invoices: () => request<InvoiceDto[]>('/billing/subscription/invoices'),
  paymentMethods: () => request<PaymentMethodDto[]>('/billing/subscription/payment-methods'),
  cancelReasons: () => request<CancelReasonDto[]>('/billing/subscription/cancel-reasons'),
  change: (planCode: string, billingCycle: 'monthly' | 'yearly') =>
    request<{ ok: boolean; mode: 'live' | 'mock'; previousPlan: string | null; newPlan: string }>(
      '/billing/subscription/change',
      { method: 'POST', body: JSON.stringify({ planCode, billingCycle }) },
    ),
  cancel: (body: { reason: string; feedback?: string; immediate?: boolean }) =>
    request<{ ok: boolean; effectiveAt: string; mode: 'live' | 'mock' }>(
      '/billing/subscription/cancel',
      { method: 'POST', body: JSON.stringify(body) },
    ),
};

// ─────────────────────────────────────────────────────────────
// 顶层组件
// ─────────────────────────────────────────────────────────────

export default function SubscriptionPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SubscriptionPageInner />
    </Suspense>
  );
}

function SubscriptionPageInner() {
  const [current, setCurrent] = useState<CurrentSubscriptionDto | null>(null);
  const [plans, setPlans] = useState<PlanCatalogDto[]>([]);
  const [invoices, setInvoices] = useState<InvoiceDto[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodDto[]>([]);
  const [reasons, setReasons] = useState<CancelReasonDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [c, p, i, pm, r] = await Promise.allSettled([
        subApi.current(),
        subApi.plans(),
        subApi.invoices(),
        subApi.paymentMethods(),
        subApi.cancelReasons(),
      ]);
      if (c.status === 'fulfilled') setCurrent(c.value);
      if (p.status === 'fulfilled') setPlans(p.value);
      if (i.status === 'fulfilled') setInvoices(i.value);
      if (pm.status === 'fulfilled') setPaymentMethods(pm.value);
      if (r.status === 'fulfilled') setReasons(r.value);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 根据后端当前 cycle 初始化 toggle
  useEffect(() => {
    if (current?.plan?.billingCycle) setCycle(current.plan.billingCycle);
  }, [current?.plan?.billingCycle]);

  const currentPlanCode = current?.plan?.code ?? null;
  const isMock = current?.stripeMode === 'mock';

  const onChangePlan = useCallback(
    async (planCode: string) => {
      if (planCode === currentPlanCode) return;
      const target = plans.find((p) => p.code === planCode);
      if (!target) return;
      const confirmMsg = current?.plan
        ? `将从 ${current.plan.name} 切换到 ${target.name} (${cycle === 'yearly' ? '年付' : '月付'})。\n会按当前周期剩余时间比例计费。`
        : `将订阅 ${target.name} (${cycle === 'yearly' ? '年付' : '月付'})。`;
      if (!window.confirm(confirmMsg)) return;
      setBusy(planCode);
      try {
        const r = await subApi.change(planCode, cycle);
        toast.success(
          r.mode === 'live'
            ? `已${current?.plan ? '切换' : '订阅'} ${target.name}`
            : `已${current?.plan ? '切换' : '订阅'} ${target.name} (演示模式)`,
        );
        await refresh();
      } catch (e: any) {
        toast.error(e?.message ?? '切换失败');
      } finally {
        setBusy(null);
      }
    },
    [currentPlanCode, plans, cycle, current?.plan, refresh],
  );

  // 月年切换:做演示性的"省 2 个月"提示
  const yearlySaveBadge = useMemo(() => {
    const sample = plans.find((p) => p.priceUsdCents > 0);
    if (!sample) return null;
    return '年付立省约 2 个月';
  }, [plans]);

  return (
    <main className="min-h-full bg-cream-50">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 lg:py-10">
        <HeaderBlock />

        {isMock && <MockBanner />}

        {loading ? (
          <PageSkeleton />
        ) : (
          <>
            <CurrentPlanCard
              current={current}
              onCancel={() => setCancelOpen(true)}
            />

            <section className="mt-10">
              <div className="flex items-end justify-between mb-4">
                <div>
                  <h2 className="font-serif text-xl text-ink-900">选择套餐</h2>
                  <p className="text-sm text-ink-500 mt-1">所有套餐每月赠送 credits, 超出按用量计费</p>
                </div>
                <CycleToggle value={cycle} onChange={setCycle} saveBadge={yearlySaveBadge} />
              </div>
              <PlanGrid
                plans={plans}
                cycle={cycle}
                currentPlanCode={currentPlanCode}
                busyCode={busy}
                onChoose={onChangePlan}
              />
            </section>

            <section className="mt-12">
              <h2 className="font-serif text-xl text-ink-900 mb-4">支付方式</h2>
              <PaymentMethodsBlock methods={paymentMethods} />
            </section>

            <section className="mt-12 mb-16">
              <h2 className="font-serif text-xl text-ink-900 mb-4">账单历史</h2>
              <InvoicesTable invoices={invoices} />
            </section>
          </>
        )}
      </div>

      {cancelOpen && current?.plan && (
        <CancelModal
          reasons={reasons}
          planName={current.plan.name}
          renewalAt={current.renewalAt}
          onClose={() => setCancelOpen(false)}
          onCanceled={() => {
            setCancelOpen(false);
            refresh();
          }}
        />
      )}
    </main>
  );
}

// ─────────────────────────────────────────────────────────────
// Header
// ─────────────────────────────────────────────────────────────

function HeaderBlock() {
  return (
    <header className="mb-8">
      <div className="flex items-center gap-3 text-xs text-ink-400">
        <Link href="/settings/billing" className="hover:text-claude-orange transition">
          充值套餐
        </Link>
        <span>›</span>
        <span className="text-ink-600">订阅管理</span>
      </div>
      <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 mt-2 font-semibold">订阅管理</h1>
      <p className="text-ink-500 mt-1 text-sm">查看当前套餐、升降级、管理支付方式与账单</p>
    </header>
  );
}

function MockBanner() {
  return (
    <div className="mb-6 border border-amber-300 bg-amber-50 rounded-2xl px-5 py-4 flex items-start gap-3">
      <div className="text-2xl leading-none mt-0.5">⚠</div>
      <div className="flex-1">
        <div className="font-medium text-amber-900">Stripe 未配置 - 当前为演示模式</div>
        <div className="text-sm text-amber-800 mt-1">
          后端未设置 <code className="px-1 py-0.5 bg-amber-100 rounded text-xs font-mono">STRIPE_SECRET_KEY</code>,
          展示的是 mock 数据。切换 / 取消按钮可以点击,但只会在本地数据库模拟,不会真实扣款。
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// CurrentPlanCard
// ─────────────────────────────────────────────────────────────

function CurrentPlanCard({
  current,
  onCancel,
}: {
  current: CurrentSubscriptionDto | null;
  onCancel: () => void;
}) {
  if (!current || !current.plan) {
    return (
      <div className="border-2 border-dashed border-cream-400 bg-white rounded-2xl p-8 text-center">
        <div className="font-serif text-2xl text-ink-900">还没有订阅</div>
        <div className="text-sm text-ink-500 mt-2">{current?.message ?? '从下方选择适合您的套餐'}</div>
      </div>
    );
  }

  const sb = STATUS_LABEL[current.status] ?? STATUS_LABEL.none;
  const daysLeft = daysBetween(current.renewalAt);
  const cancelDaysLeft = daysBetween(current.cancelAt);

  return (
    <div className="border border-claude-300 bg-white rounded-2xl shadow-soft p-6">
      <div className="flex flex-col md:flex-row md:items-start gap-6">
        <div className="flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="text-xs uppercase tracking-wider text-ink-400 font-medium">当前套餐</div>
            <span className={`text-[11px] px-2 py-0.5 rounded-full border ${sb.tone}`}>{sb.label}</span>
            {current.cancelAtPeriodEnd && (
              <span className="text-[11px] px-2 py-0.5 rounded-full border bg-cream-100 text-ink-600 border-cream-300">
                已申请取消
              </span>
            )}
          </div>
          <div className="flex items-baseline gap-3 mt-1">
            <div className="font-serif text-3xl text-ink-900">{current.plan.name}</div>
            <div className="text-ink-500 text-sm">
              {fmtUsd(current.plan.priceUsdCents)}
              <span className="ml-1">/ {current.plan.billingCycle === 'yearly' ? '年' : '月'}</span>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-y-2 gap-x-6 text-sm">
            <Field label="每月赠送 credits" value={current.plan.creditsIncluded.toLocaleString()} />
            <Field label="座位数" value={String(current.seats)} />
            {current.trialEnd && <Field label="试用结束" value={fmtDate(current.trialEnd)} />}
            {current.cancelAtPeriodEnd ? (
              <Field
                label="将于"
                value={`${fmtDate(current.cancelAt)} 停用${cancelDaysLeft != null ? ` (${cancelDaysLeft} 天后)` : ''}`}
                tone="warn"
              />
            ) : (
              <Field
                label="下次续费"
                value={`${fmtDate(current.renewalAt)}${daysLeft != null ? ` (${daysLeft} 天后)` : ''}`}
              />
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2 min-w-[10rem]">
          <Link
            href="#plans"
            className="px-4 py-2 text-center rounded-lg border border-claude-orange text-claude-orange text-sm hover:bg-cream-50 transition"
          >
            升级 / 降级
          </Link>
          {!current.cancelAtPeriodEnd && current.status !== 'canceled' && (
            <button
              onClick={onCancel}
              className="px-4 py-2 rounded-lg text-red-600 text-sm hover:bg-red-50 transition border border-transparent hover:border-red-200"
            >
              取消订阅
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, tone }: { label: string; value: string; tone?: 'warn' }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wider text-ink-400">{label}</div>
      <div className={`text-sm mt-0.5 ${tone === 'warn' ? 'text-amber-700 font-medium' : 'text-ink-800'}`}>{value}</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Plan grid + cycle toggle
// ─────────────────────────────────────────────────────────────

function CycleToggle({
  value,
  onChange,
  saveBadge,
}: {
  value: 'monthly' | 'yearly';
  onChange: (v: 'monthly' | 'yearly') => void;
  saveBadge: string | null;
}) {
  return (
    <div className="flex items-center gap-3">
      {value === 'yearly' && saveBadge && (
        <span className="text-xs text-emerald-700 bg-emerald-50 px-2 py-1 rounded-full border border-emerald-200">
          {saveBadge}
        </span>
      )}
      <div className="inline-flex border border-cream-400 rounded-lg overflow-hidden text-sm">
        <button
          onClick={() => onChange('monthly')}
          className={`px-3 py-1.5 transition ${value === 'monthly' ? 'bg-claude-orange text-white' : 'bg-white text-ink-600 hover:bg-cream-100'}`}
        >
          月付
        </button>
        <button
          onClick={() => onChange('yearly')}
          className={`px-3 py-1.5 transition ${value === 'yearly' ? 'bg-claude-orange text-white' : 'bg-white text-ink-600 hover:bg-cream-100'}`}
        >
          年付
        </button>
      </div>
    </div>
  );
}

function PlanGrid({
  plans,
  cycle,
  currentPlanCode,
  busyCode,
  onChoose,
}: {
  plans: PlanCatalogDto[];
  cycle: 'monthly' | 'yearly';
  currentPlanCode: string | null;
  busyCode: string | null;
  onChoose: (code: string) => void;
}) {
  // 后端只返回 monthly 价格,这里基于约定算 yearly = monthly * 10 (省 2 月)
  const calcPrice = (p: PlanCatalogDto): { cents: number; suffix: string } => {
    if (cycle === 'yearly') {
      return { cents: Math.round(p.priceUsdCents * 10), suffix: '/年' };
    }
    return { cents: p.priceUsdCents, suffix: '/月' };
  };

  if (plans.length === 0) {
    return <div className="text-sm text-ink-400 py-12 text-center">套餐目录暂未配置</div>;
  }

  return (
    <div id="plans" className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {plans.map((p) => {
        const isCurrent = p.code === currentPlanCode;
        const { cents, suffix } = calcPrice(p);
        return (
          <PlanCard
            key={p.code}
            plan={p}
            priceCents={cents}
            priceSuffix={suffix}
            isCurrent={isCurrent}
            busy={busyCode === p.code}
            onChoose={() => onChoose(p.code)}
          />
        );
      })}
    </div>
  );
}

function PlanCard({
  plan,
  priceCents,
  priceSuffix,
  isCurrent,
  busy,
  onChoose,
}: {
  plan: PlanCatalogDto;
  priceCents: number;
  priceSuffix: string;
  isCurrent: boolean;
  busy: boolean;
  onChoose: () => void;
}) {
  const features = formatFeatures(plan.features);
  return (
    <div
      className={`relative bg-white rounded-2xl p-6 transition flex flex-col ${
        isCurrent
          ? 'border-2 border-claude-orange shadow-lift'
          : plan.recommended
            ? 'border-2 border-claude-300 shadow-soft hover:shadow-lift'
            : 'border border-cream-400 hover:border-claude-300 hover:shadow-soft'
      }`}
    >
      {plan.recommended && !isCurrent && (
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-claude-orange text-white text-[11px] px-3 py-0.5 rounded-full font-medium shadow-soft">
          推荐
        </div>
      )}
      {isCurrent && (
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-emerald-600 text-white text-[11px] px-3 py-0.5 rounded-full font-medium shadow-soft">
          当前套餐
        </div>
      )}

      <div className="font-serif text-xl text-ink-900">{plan.name}</div>
      <div className="flex items-baseline gap-1 mt-3">
        <span className="font-serif text-3xl text-claude-orange">{fmtUsd(priceCents)}</span>
        <span className="text-sm text-ink-500">{priceSuffix}</span>
      </div>
      <div className="text-xs text-ink-500 mt-1">{plan.creditsIncluded.toLocaleString()} credits/月</div>

      <ul className="mt-4 space-y-2 text-sm text-ink-700 flex-1">
        {features.map((f, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className="text-emerald-600 mt-0.5">✓</span>
            <span>{f}</span>
          </li>
        ))}
      </ul>

      <button
        onClick={onChoose}
        disabled={isCurrent || busy}
        className={`mt-5 w-full py-2 rounded-lg text-sm font-medium transition ${
          isCurrent
            ? 'bg-cream-200 text-ink-500 cursor-default'
            : busy
              ? 'bg-claude-200 text-white'
              : plan.recommended
                ? 'bg-claude-orange text-white hover:bg-claude-600 shadow-soft hover:shadow-lift hover:-translate-y-px'
                : 'border border-claude-orange text-claude-orange hover:bg-cream-50'
        }`}
      >
        {isCurrent ? '当前套餐' : busy ? '处理中…' : '选择此套餐'}
      </button>

      {plan.source === 'mock' && (
        <div className="mt-2 text-[11px] text-ink-400 text-center">演示数据</div>
      )}
    </div>
  );
}

/**
 * features JSON → 自然语言文案。
 *   常见 key: seats / dailyImageGen / monthlyAgentRuns / support / highlight[]
 */
function formatFeatures(features: Record<string, unknown> | null | undefined): string[] {
  if (!features || typeof features !== 'object') return [];
  const out: string[] = [];

  const f: any = features;
  if (Array.isArray(f.highlight)) {
    for (const h of f.highlight) if (typeof h === 'string') out.push(h);
  }
  if (typeof f.seats === 'number') out.push(`${f.seats} 个席位`);
  if (typeof f.dailyImageGen === 'number') out.push(`每日 ${f.dailyImageGen} 次 AI 出图`);
  if (typeof f.monthlyAgentRuns === 'number') out.push(`每月 ${f.monthlyAgentRuns.toLocaleString()} 次 Agent 执行`);
  if (typeof f.support === 'string') {
    const map: Record<string, string> = {
      community: '社区支持',
      priority: '优先邮件支持',
      dedicated: '专属客户成功经理',
    };
    out.push(map[f.support] ?? `支持: ${f.support}`);
  }
  // fallback: 兜底把其它字段也展示
  if (out.length === 0) {
    for (const [k, v] of Object.entries(f)) {
      if (k === 'recommended' || k === 'highlight') continue;
      out.push(`${k}: ${String(v)}`);
    }
  }
  return out.slice(0, 6);
}

// ─────────────────────────────────────────────────────────────
// PaymentMethods
// ─────────────────────────────────────────────────────────────

function PaymentMethodsBlock({ methods }: { methods: PaymentMethodDto[] }) {
  if (methods.length === 0) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-6 text-center text-sm text-ink-400">
        未绑定支付方式
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {methods.map((m) => (
        <PaymentMethodCard key={m.id} method={m} />
      ))}
    </div>
  );
}

function PaymentMethodCard({ method }: { method: PaymentMethodDto }) {
  const brand = brandLogo(method.brand);
  const isExpired = (() => {
    if (!method.expMonth || !method.expYear) return false;
    const exp = new Date(method.expYear, method.expMonth - 1, 1);
    return exp.getTime() < Date.now();
  })();
  return (
    <div
      className={`relative rounded-2xl p-6 text-white shadow-soft overflow-hidden ${
        method.brand === 'visa'
          ? 'bg-gradient-to-br from-sky-700 to-sky-900'
          : method.brand === 'mastercard'
            ? 'bg-gradient-to-br from-rose-700 to-amber-700'
            : method.brand === 'amex'
              ? 'bg-gradient-to-br from-slate-700 to-slate-900'
              : 'bg-gradient-to-br from-ink-800 to-ink-900'
      }`}
    >
      <div className="flex items-start justify-between">
        <div className="font-serif text-xl tracking-wide">{brand}</div>
        <div className="flex gap-2">
          {method.isDefault && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/20 backdrop-blur-sm">默认</span>
          )}
          {method.mock && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/20 backdrop-blur-sm">演示</span>
          )}
        </div>
      </div>
      <div className="mt-6 font-mono text-lg tracking-widest">•••• •••• •••• {method.last4}</div>
      <div className="mt-4 flex items-end justify-between text-xs text-white/80">
        <div>
          <div className="opacity-70 text-[10px] uppercase">到期</div>
          <div className={isExpired ? 'text-amber-200 font-medium' : ''}>
            {String(method.expMonth).padStart(2, '0')} / {String(method.expYear).slice(-2)}
            {isExpired && ' · 已过期'}
          </div>
        </div>
        {!method.mock && (
          <button className="text-white/80 hover:text-white text-xs underline-offset-2 hover:underline">
            管理
          </button>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// InvoicesTable
// ─────────────────────────────────────────────────────────────

function InvoicesTable({ invoices }: { invoices: InvoiceDto[] }) {
  if (invoices.length === 0) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-6 text-center text-sm text-ink-400">
        暂无账单
      </div>
    );
  }
  return (
    <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-cream-100 text-ink-600 text-xs uppercase tracking-wider">
          <tr>
            <th className="text-left py-3 px-5">编号</th>
            <th className="text-left py-3 px-5">日期</th>
            <th className="text-left py-3 px-5">周期</th>
            <th className="text-left py-3 px-5">状态</th>
            <th className="text-right py-3 px-5">金额</th>
            <th className="text-right py-3 px-5"></th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((inv, i) => {
            const sb = INVOICE_STATUS_LABEL[inv.status] ?? INVOICE_STATUS_LABEL.draft;
            const period =
              inv.periodStart && inv.periodEnd ? `${fmtDate(inv.periodStart)} – ${fmtDate(inv.periodEnd)}` : '—';
            return (
              <tr key={inv.id} className={i < invoices.length - 1 ? 'border-b border-cream-200' : ''}>
                <td className="py-3 px-5 font-mono text-xs text-ink-700">
                  {inv.number}
                  {inv.mock && <span className="ml-2 text-[10px] text-ink-400">演示</span>}
                </td>
                <td className="py-3 px-5 text-ink-700">{fmtDate(inv.createdAt)}</td>
                <td className="py-3 px-5 text-ink-500 text-xs">{period}</td>
                <td className="py-3 px-5">
                  <span className={`text-[11px] px-2 py-0.5 rounded ${sb.tone}`}>{sb.label}</span>
                </td>
                <td className="py-3 px-5 text-right font-medium text-ink-900">
                  {fmtUsd(inv.amountCents, inv.currency)}
                </td>
                <td className="py-3 px-5 text-right">
                  {inv.hostedUrl ? (
                    <a
                      href={inv.hostedUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-claude-orange hover:underline"
                    >
                      查看
                    </a>
                  ) : inv.pdfUrl ? (
                    <a
                      href={inv.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-claude-orange hover:underline"
                    >
                      PDF
                    </a>
                  ) : (
                    <span className="text-xs text-ink-300">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// CancelModal
// ─────────────────────────────────────────────────────────────

function CancelModal({
  reasons,
  planName,
  renewalAt,
  onClose,
  onCanceled,
}: {
  reasons: CancelReasonDto[];
  planName: string;
  renewalAt: string | null;
  onClose: () => void;
  onCanceled: () => void;
}) {
  const [step, setStep] = useState<'reason' | 'confirm'>('reason');
  const [reason, setReason] = useState<string>('');
  const [feedback, setFeedback] = useState<string>('');
  const [immediate, setImmediate] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const selected = reasons.find((r) => r.value === reason);

  const submit = async () => {
    if (!reason) {
      toast.error('请选择原因');
      return;
    }
    setSubmitting(true);
    try {
      const r = await subApi.cancel({
        reason,
        feedback: feedback.trim() || undefined,
        immediate,
      });
      toast.success(
        immediate
          ? '订阅已立即取消'
          : `订阅将在 ${fmtDate(r.effectiveAt)} 生效取消`,
      );
      onCanceled();
    } catch (e: any) {
      toast.error(e?.message ?? '取消失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 backdrop-blur-sm p-4">
      <div
        className="bg-white rounded-2xl shadow-lift max-w-lg w-full p-6 max-h-[85vh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-modal-title"
      >
        <div className="flex items-start justify-between">
          <div>
            <h3 id="cancel-modal-title" className="font-serif text-2xl text-ink-900">
              取消订阅
            </h3>
            <p className="text-sm text-ink-500 mt-1">
              当前: <span className="font-medium text-ink-700">{planName}</span>
              {renewalAt && <span> · 下次续费 {fmtDate(renewalAt)}</span>}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭"
            className="text-ink-400 hover:text-ink-700 text-2xl leading-none -mt-1"
          >
            ×
          </button>
        </div>

        {step === 'reason' && (
          <>
            <div className="mt-5">
              <label className="block text-sm font-medium text-ink-800 mb-2">
                能告诉我们离开的原因吗?
              </label>
              <div className="space-y-2">
                {reasons.map((r) => (
                  <label
                    key={r.value}
                    className={`flex items-start gap-3 p-3 rounded-lg cursor-pointer border transition ${
                      reason === r.value
                        ? 'border-claude-orange bg-cream-50'
                        : 'border-cream-300 hover:border-cream-500 hover:bg-cream-50/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel-reason"
                      value={r.value}
                      checked={reason === r.value}
                      onChange={(e) => setReason(e.target.value)}
                      className="mt-1 accent-claude-orange"
                    />
                    <div className="flex-1">
                      <div className="text-sm font-medium text-ink-800">{r.label}</div>
                      {reason === r.value && (
                        <div className="text-xs text-ink-500 mt-0.5">{r.followup}</div>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {selected && (
              <div className="mt-4">
                <label className="block text-sm font-medium text-ink-800 mb-1">
                  补充说明 <span className="text-ink-400 font-normal">(可选)</span>
                </label>
                <textarea
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value.slice(0, 2000))}
                  rows={3}
                  placeholder={selected.followup}
                  className="w-full px-3 py-2 border border-cream-400 rounded-lg text-sm focus:border-claude-orange focus:ring-1 focus:ring-claude-orange/30 focus:outline-none resize-none"
                />
                <div className="text-[11px] text-ink-400 mt-0.5 text-right">{feedback.length}/2000</div>
              </div>
            )}

            <div className="mt-4 p-3 bg-cream-50 rounded-lg">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={immediate}
                  onChange={(e) => setImmediate(e.target.checked)}
                  className="mt-0.5 accent-red-600"
                />
                <div className="text-sm">
                  <div className="text-ink-800">立即取消</div>
                  <div className="text-xs text-ink-500 mt-0.5">
                    {immediate
                      ? '勾选: 取消后立即失效, 不享用剩余周期 (无退款)'
                      : '默认: 周期结束才停用, 期间仍可使用'}
                  </div>
                </div>
              </label>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm text-ink-700 hover:bg-cream-100 rounded-lg transition"
              >
                继续保留订阅
              </button>
              <button
                onClick={() => setStep('confirm')}
                disabled={!reason}
                className="px-4 py-2 text-sm rounded-lg bg-ink-900 text-cream-50 hover:bg-ink-800 disabled:bg-ink-400 disabled:cursor-not-allowed transition"
              >
                下一步
              </button>
            </div>
          </>
        )}

        {step === 'confirm' && (
          <>
            <div className="mt-5 p-4 rounded-lg bg-red-50 border border-red-200">
              <div className="text-sm text-red-900 font-medium">确认取消?</div>
              <div className="text-xs text-red-800 mt-1">
                {immediate ? (
                  <>取消将<strong>立即</strong>生效, 现有 credits 和高级功能将不可用。</>
                ) : (
                  <>
                    取消将在 <strong>{fmtDate(renewalAt)}</strong> 生效, 在此之前您仍可正常使用所有功能。
                  </>
                )}
              </div>
            </div>

            <div className="mt-4 text-sm text-ink-700">
              <div className="text-ink-500 text-xs uppercase mb-1">您选择的原因</div>
              <div className="font-medium">{selected?.label}</div>
              {feedback && (
                <div className="mt-2">
                  <div className="text-ink-500 text-xs uppercase mb-1">补充说明</div>
                  <div className="text-ink-700 whitespace-pre-wrap text-sm bg-cream-50 p-2 rounded">
                    {feedback}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setStep('reason')}
                className="px-4 py-2 text-sm text-ink-700 hover:bg-cream-100 rounded-lg transition"
              >
                返回修改
              </button>
              <button
                onClick={submit}
                disabled={submitting}
                className="px-4 py-2 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:bg-red-300 transition"
              >
                {submitting ? '处理中…' : '确认取消订阅'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Loading skeletons
// ─────────────────────────────────────────────────────────────

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <div className="border border-cream-400 bg-white rounded-2xl p-6 animate-pulse">
        <div className="h-3 w-24 bg-cream-200 rounded" />
        <div className="h-7 w-40 bg-cream-200 rounded mt-3" />
        <div className="grid grid-cols-2 gap-4 mt-6">
          <div className="h-4 bg-cream-200 rounded" />
          <div className="h-4 bg-cream-200 rounded" />
          <div className="h-4 bg-cream-200 rounded" />
          <div className="h-4 bg-cream-200 rounded" />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="border border-cream-400 bg-white rounded-2xl p-6 animate-pulse h-64">
            <div className="h-5 w-20 bg-cream-200 rounded" />
            <div className="h-8 w-24 bg-cream-200 rounded mt-3" />
            <div className="space-y-2 mt-6">
              <div className="h-3 w-3/4 bg-cream-200 rounded" />
              <div className="h-3 w-2/3 bg-cream-200 rounded" />
              <div className="h-3 w-1/2 bg-cream-200 rounded" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
