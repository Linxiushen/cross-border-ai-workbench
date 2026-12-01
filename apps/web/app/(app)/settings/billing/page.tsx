'use client';

import { useCallback, useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import { LoadError } from '@/components/ui/load-error';
import { friendlyError } from '@/lib/error-message';

interface CatalogItem {
  id: string;
  kind: string;
  label: string;
  amountUsdCents: number;
  amountCnyFen: number;
  credits: number;
  description: string;
}

interface Order {
  id: string;
  provider: string;
  kind: string;
  amountCents: number;
  currency: string;
  creditsAdded: number;
  status: string;
  createdAt: string;
  paidAt: string | null;
}

export default function BillingPage() {
  return (
    <Suspense fallback={null}>
      <BillingPageInner />
    </Suspense>
  );
}

function BillingPageInner() {
  const search = useSearchParams();
  const status = search.get('status');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [provider, setProvider] = useState<'stripe' | 'wechat' | 'alipay'>('stripe');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(status === 'success' ? '✓ 支付成功！积分已自动到账。' : null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [c, o] = await Promise.all([api.listCatalog(), api.listOrders()]);
      setCatalog(c.items as any);
      setOrders(o as any);
    } catch (error) {
      setLoadError(friendlyError(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function onCheckout(catalogId: string) {
    setBusy(catalogId);
    try {
      const res = await api.checkout(catalogId, provider);
      if (res.checkoutUrl) {
        window.location.href = res.checkoutUrl;
      } else if (res.qrCodeUrl) {
        setNote(`订单已创建（${res.note ?? ''}），实际接入需补 ${provider} SDK。订单 ID: ${res.orderId}`);
        await refresh();
      }
    } catch (e: any) {
      // 没配 Stripe key 时 fallback：开发模式下直接模拟支付
      if (e.status === 400 && e.detail?.includes('Stripe not configured')) {
        try {
          const res2 = await api.checkout(catalogId, 'wechat');
          await api.devSimulatePaid(res2.orderId);
          setNote(`✓ 已模拟支付成功（开发模式，无 Stripe key）。+${catalog.find(c => c.id === catalogId)?.credits} 积分到账`);
          await refresh();
        } catch (ee: any) {
          setNote(`✗ ${ee.message}`);
        }
      } else {
        setNote(`✗ ${e.message}`);
      }
    } finally {
      setBusy(null);
    }
  }

  const topups = catalog.filter((c) => c.kind === 'credit_topup');
  const subs = catalog.filter((c) => c.kind === 'subscription');

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-5xl mx-auto">
      <div className="mb-10">
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">充值 & 套餐</h1>
        <p className="text-ink-500 mt-2">选择按需加购积分包，或订阅套餐享受更高额度与优先级</p>
      </div>

      {note && (
        <div className={`mb-6 px-4 py-3 rounded-lg text-sm ${
          note.startsWith('✓') ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
          : note.startsWith('✗') ? 'bg-claude-50 text-claude-700 border border-claude-200'
          : 'bg-cream-200 text-ink-700 border border-cream-400'
        }`}>{note}</div>
      )}

      {loading ? <p role="status" className="py-12 text-sm text-ink-400">正在加载套餐与订单…</p> : loadError ? (
        <LoadError title="套餐与订单加载失败" message={loadError} onRetry={() => void refresh()} />
      ) : <>
      <div className="mb-6 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-500 mr-2">支付方式</span>
        {(['stripe', 'wechat', 'alipay'] as const).map((p) => (
          <button
            key={p}
            onClick={() => setProvider(p)}
            className={`px-3 py-1.5 rounded-md border ${
              provider === p ? 'bg-ink-900 text-cream-50 border-ink-900' : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400'
            }`}
          >
            {p === 'stripe' ? 'Stripe (USD)' : p === 'wechat' ? '微信支付 (CNY)' : '支付宝 (CNY)'}
          </button>
        ))}
      </div>

      <section className="mb-10">
        <h2 className="font-serif text-xl text-ink-900 mb-4">积分加购</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {topups.map((c) => (
            <PlanCard key={c.id} item={c} provider={provider} busy={busy === c.id} onClick={() => onCheckout(c.id)} />
          ))}
        </div>
      </section>

      <section className="mb-10">
        <h2 className="font-serif text-xl text-ink-900 mb-4">订阅套餐</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {subs.map((c) => (
            <PlanCard key={c.id} item={c} provider={provider} busy={busy === c.id} onClick={() => onCheckout(c.id)} isSub />
          ))}
        </div>
      </section>

      <section>
        <h2 className="font-serif text-xl text-ink-900 mb-4">订单历史</h2>
        <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
          {orders.length === 0 && (
            <div className="px-6 py-10 text-center text-ink-400 text-sm">还没有订单</div>
          )}
          {orders.map((o, i) => (
            <div key={o.id} className={`px-6 py-4 flex items-center gap-4 ${i < orders.length - 1 ? 'border-b border-cream-200' : ''}`}>
              <div className="flex-1">
                <div className="text-sm text-ink-800">{(o as any).metadata?.label ?? `${o.kind} · ${o.creditsAdded} 积分`}</div>
                <div className="text-xs text-ink-400 mt-1">
                  {new Date(o.createdAt).toLocaleString('zh-CN')} · {o.provider} · {(o.amountCents / 100).toFixed(2)} {o.currency}
                </div>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded ${
                o.status === 'paid' ? 'bg-emerald-100 text-emerald-700'
                : o.status === 'pending' ? 'bg-amber-100 text-amber-700'
                : 'bg-cream-300 text-ink-600'
              }`}>
                {o.status}
              </span>
            </div>
          ))}
        </div>
      </section>
      </>}
    </main>
  );
}

function PlanCard({ item, provider, busy, isSub, onClick }: { item: CatalogItem; provider: string; busy: boolean; isSub?: boolean; onClick: () => void }) {
  const price = provider === 'stripe' ? `$${(item.amountUsdCents / 100).toFixed(2)}` : `¥${(item.amountCnyFen / 100).toFixed(2)}`;
  return (
    <div className="bg-white border border-cream-400 hover:border-claude-400 rounded-2xl p-6 transition">
      <div className="text-[11px] uppercase tracking-wider text-ink-400 font-medium">{isSub ? '订阅' : '加购'}</div>
      <div className="font-serif text-xl text-ink-900 mt-1">{item.label}</div>
      <div className="font-serif text-3xl text-claude-600 mt-3">{price}{isSub && <span className="text-sm text-ink-400 ml-1">/月</span>}</div>
      <div className="text-xs text-ink-500 mt-2">+{item.credits.toLocaleString()} 积分</div>
      <p className="text-sm text-ink-600 mt-4 leading-relaxed">{item.description}</p>
      <button
        onClick={onClick}
        disabled={busy}
        className="w-full mt-5 px-4 py-2 bg-ink-900 hover:bg-ink-800 disabled:bg-ink-400 text-cream-50 text-sm rounded-lg"
      >
        {busy ? '处理中…' : isSub ? '立即订阅' : '立即购买'}
      </button>
    </div>
  );
}
