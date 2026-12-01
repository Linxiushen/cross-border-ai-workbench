'use client';

import { useEffect, useMemo, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';

type PlatformStatus = 'live' | 'env' | 'scaffold' | 'soon';
type CategoryKey = 'marketplace' | 'ads' | 'payment' | 'llm' | 'notify' | 'logistics';

type Region = { id: string; label: string };

type Platform = {
  id: string;
  name: string;
  category: CategoryKey;
  status: PlatformStatus;
  icon: string;
  color: string;
  desc: string;
  // OAuth (live)
  authorizeUrl?: (region: string) => string;
  regions?: Region[];
  // env-driven (live)
  envHint?: string;
  envReady?: boolean; // assumed true at runtime; UI may degrade if backend says otherwise
  // SCAFFOLD warn text (used as tooltip)
  scaffoldHint?: string;
  // soon CTA
  mailtoSubject?: string;
  // optional internal link
  internalHref?: string;
  internalCta?: string;
};

const CATEGORIES: { key: CategoryKey; label: string }[] = [
  { key: 'marketplace', label: '电商平台' },
  { key: 'ads',         label: '广告与数据' },
  { key: 'payment',     label: '支付' },
  { key: 'llm',         label: 'LLM 厂商' },
  { key: 'notify',      label: '通讯通知' },
  { key: 'logistics',   label: '物流' },
];

const AMAZON_REGIONS: Region[] = [
  { id: 'US', label: 'US · 美国' },
  { id: 'UK', label: 'UK · 英国' },
  { id: 'DE', label: 'DE · 德国' },
  { id: 'JP', label: 'JP · 日本' },
];

const TIKTOK_REGIONS: Region[] = [
  { id: 'US', label: 'US · 美国' },
  { id: 'GB', label: 'UK · 英国' },
  { id: 'SG', label: 'SG · 新加坡' },
  { id: 'MY', label: 'MY · 马来西亚' },
  { id: 'ID', label: 'ID · 印度尼西亚' },
  { id: 'PH', label: 'PH · 菲律宾' },
  { id: 'VN', label: 'VN · 越南' },
  { id: 'TH', label: 'TH · 泰国' },
];

const PLATFORMS: Platform[] = [
  // ─── 电商平台 ───
  {
    id: 'amazon',
    name: 'Amazon SP-API',
    category: 'marketplace',
    status: 'live',
    icon: 'A',
    color: '#FF9900',
    desc: '官方 SP-API · listings / orders / inventory / 广告报表全量接入',
    authorizeUrl: (r) => `/api/v1/amazon/authorize?marketplace=${r}`,
    regions: AMAZON_REGIONS,
    envHint: 'AMAZON_LWA_CLIENT_*',
  },
  {
    id: 'tiktok',
    name: 'TikTok Shop',
    category: 'marketplace',
    status: 'live',
    icon: 'T',
    color: '#000000',
    desc: '官方 HMAC 签名 · products / orders / 创作者带货数据',
    authorizeUrl: (r) => `/api/v1/tiktok/authorize?region=${r}`,
    regions: TIKTOK_REGIONS,
    envHint: 'TIKTOK_APP_*',
  },
  {
    id: 'shopify',
    name: 'Shopify',
    category: 'marketplace',
    status: 'scaffold',
    icon: 'S',
    color: '#95BF47',
    desc: '已支持发布通道 · OAuth 鉴权即将开放',
    scaffoldHint: 'Shopify 已支持发布通道,OAuth 即将开放',
  },
  {
    id: 'walmart',     name: 'Walmart',      category: 'marketplace', status: 'soon', icon: 'W', color: '#0071CE',
    desc: '北美第二大零售渠道,已在排期', mailtoSubject: '希望支持 Walmart',
  },
  {
    id: 'temu',        name: 'Temu',         category: 'marketplace', status: 'soon', icon: 'Te', color: '#FB7701',
    desc: '拼多多海外快增长渠道', mailtoSubject: '希望支持 Temu',
  },
  {
    id: 'ebay',        name: 'eBay',         category: 'marketplace', status: 'soon', icon: 'e', color: '#E53238',
    desc: '老牌 C2C / B2C 全球市场', mailtoSubject: '希望支持 eBay',
  },
  {
    id: 'lazada',      name: 'Lazada',       category: 'marketplace', status: 'soon', icon: 'L', color: '#0F146D',
    desc: '东南亚阿里系平台', mailtoSubject: '希望支持 Lazada',
  },
  {
    id: 'mercadolibre', name: 'MercadoLibre', category: 'marketplace', status: 'soon', icon: 'M', color: '#FFE600',
    desc: '拉美最大电商平台', mailtoSubject: '希望支持 MercadoLibre',
  },
  {
    id: 'aliexpress',  name: 'AliExpress',   category: 'marketplace', status: 'soon', icon: 'Æ', color: '#E62E04',
    desc: '阿里跨境通用平台', mailtoSubject: '希望支持 AliExpress',
  },

  // ─── 广告与数据 ───
  {
    id: 'amazon-ads',
    name: 'Amazon Ads',
    category: 'ads',
    status: 'scaffold',
    icon: 'Ad',
    color: '#232F3E',
    desc: '广告数据管道脚手架就绪 · 当前返回演示数据',
    scaffoldHint: '后端返回演示数据,生产 SDK 待接入 · 需先连接 Amazon SP-API',
    internalHref: '/ppc-autopilot',
    internalCta: '查看广告工作台',
  },
  {
    id: 'keepa',       name: 'Keepa',         category: 'ads', status: 'soon', icon: 'K',  color: '#A8451A',
    desc: 'Amazon 历史价格 / BSR 数据', mailtoSubject: '希望支持 Keepa',
  },
  {
    id: 'apify',       name: 'Apify',         category: 'ads', status: 'soon', icon: 'Ap', color: '#FF9012',
    desc: '通用爬虫与数据抓取', mailtoSubject: '希望支持 Apify',
  },
  {
    id: 'google-trends', name: 'Google Trends', category: 'ads', status: 'soon', icon: 'G', color: '#4285F4',
    desc: '关键词趋势与季节性洞察', mailtoSubject: '希望支持 Google Trends',
  },

  // ─── 支付 ───
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'payment',
    status: 'env',
    icon: 'S$',
    color: '#635BFF',
    desc: '订阅计费 · 平台级配置(非租户 OAuth)',
    envHint: 'STRIPE_SECRET_KEY · STRIPE_WEBHOOK_SECRET',
    envReady: true,
    internalHref: '/settings/subscription',
    internalCta: '查看订阅',
  },
  {
    id: 'wechat-pay',
    name: '微信支付',
    category: 'payment',
    status: 'scaffold',
    icon: '微',
    color: '#07C160',
    desc: '后端 Stub QR 已联通 · 生产 SDK 待对接',
    scaffoldHint: '微信支付 SDK 待接入',
  },
  {
    id: 'alipay',
    name: '支付宝',
    category: 'payment',
    status: 'scaffold',
    icon: '支',
    color: '#1677FF',
    desc: '后端 Stub QR 已联通 · 生产 SDK 待对接',
    scaffoldHint: '支付宝 SDK 待接入',
  },
  {
    id: 'paypal',      name: 'PayPal', category: 'payment', status: 'soon', icon: 'P', color: '#003087',
    desc: '海外通用支付', mailtoSubject: '希望支持 PayPal',
  },

  // ─── LLM 厂商 ───
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    category: 'llm',
    status: 'env',
    icon: 'C',
    color: '#0F8F6F',
    desc: 'LinkFox 默认推理引擎 · 真实 SDK',
    envHint: 'ANTHROPIC_API_KEY',
    envReady: true,
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    category: 'llm',
    status: 'env',
    icon: 'D',
    color: '#4D6BFE',
    desc: '兼容模式 · 通过 ANTHROPIC_BASE_URL 代理',
    envHint: 'ANTHROPIC_BASE_URL · LLM_MODEL_OVERRIDE',
    envReady: true,
  },
  {
    id: 'openai',      name: 'OpenAI',         category: 'llm', status: 'soon', icon: 'O',  color: '#10A37F',
    desc: 'GPT 系列适配中', mailtoSubject: '希望支持 OpenAI',
  },
  {
    id: 'gemini',      name: 'Google Gemini',  category: 'llm', status: 'soon', icon: 'G★', color: '#4796E3',
    desc: 'Gemini 系列适配中', mailtoSubject: '希望支持 Google Gemini',
  },

  // ─── 通讯通知 ───
  {
    id: 'slack',
    name: 'Slack',
    category: 'notify',
    status: 'env',
    icon: '#',
    color: '#4A154B',
    desc: '告警 Webhook 已生效',
    envHint: 'ALERT_SLACK_WEBHOOK_URL',
    envReady: true,
  },
  {
    id: 'email',
    name: 'Email (Resend)',
    category: 'notify',
    status: 'env',
    icon: '@',
    color: '#000000',
    desc: '邮件告警 · 走 Resend 投递',
    envHint: 'ALERT_RESEND_API_KEY · ALERT_EMAIL_PROVIDER',
    envReady: true,
  },
  {
    id: 'lark',        name: '飞书 (Lark)',    category: 'notify', status: 'soon', icon: '飞', color: '#00D6B9',
    desc: '企业通讯与告警分发', mailtoSubject: '希望支持飞书',
  },
  {
    id: 'dingtalk',    name: '钉钉 (DingTalk)', category: 'notify', status: 'soon', icon: '钉', color: '#1296DB',
    desc: '阿里系企业通讯', mailtoSubject: '希望支持钉钉',
  },
  {
    id: 'discord',     name: 'Discord',         category: 'notify', status: 'soon', icon: 'Dc', color: '#5865F2',
    desc: '社区与团队通讯', mailtoSubject: '希望支持 Discord',
  },

  // ─── 物流 ───
  {
    id: 'shipstation', name: 'ShipStation', category: 'logistics', status: 'soon', icon: 'Sh',  color: '#0F4C81',
    desc: '多承运商面单聚合', mailtoSubject: '希望支持 ShipStation',
  },
  {
    id: 'dhl',         name: 'DHL',         category: 'logistics', status: 'soon', icon: 'DHL', color: '#FFCC00',
    desc: '国际快递头部承运商', mailtoSubject: '希望支持 DHL',
  },
];

export default function IntegrationsPage() {
  return (
    <Suspense fallback={null}>
      <IntegrationsPageInner />
    </Suspense>
  );
}

function IntegrationsPageInner() {
  const params = useSearchParams();
  const router = useRouter();
  const just = params.get('status') === 'connected' ? params.get('platform') : null;
  const justPlatform = useMemo(
    () => (just ? PLATFORMS.find((p) => p.id === just) : null),
    [just],
  );

  // backend-confirmed connected platforms (Amazon / TikTok). frontend-only: probe lightweight endpoints.
  const [connected, setConnected] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const token = getToken();
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };

    Promise.allSettled([
      fetch('/api/v1/amazon-sp/accounts', { headers })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const arr = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : [];
          if (arr.length) setConnected((c) => ({ ...c, amazon: true }));
        })
        .catch(() => {}),
      fetch('/api/v1/tiktok/shops', { headers })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const arr = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : [];
          if (arr.length) setConnected((c) => ({ ...c, tiktok: true }));
        })
        .catch(() => {}),
    ]);
  }, []);

  // clear ?status=connected from URL after 6s so refresh doesn't re-show banner
  useEffect(() => {
    if (!just) return;
    const t = setTimeout(() => router.replace('/settings/integrations'), 6000);
    return () => clearTimeout(t);
  }, [just, router]);

  // filters
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] =
    useState<'all' | 'ready' | 'pending' | 'soon'>('all');
  const [catFilter, setCatFilter] = useState<'all' | CategoryKey>('all');

  // counts (filtered by status only, derived once)
  const counts = useMemo(() => {
    let ready = 0, pending = 0, soon = 0;
    for (const p of PLATFORMS) {
      const eff = effectiveBucket(p, connected);
      if (eff === 'ready') ready++;
      else if (eff === 'pending') pending++;
      else if (eff === 'soon') soon++;
    }
    return { total: PLATFORMS.length, ready, pending, soon };
  }, [connected]);

  // visible list after all filters
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PLATFORMS.filter((p) => {
      if (catFilter !== 'all' && p.category !== catFilter) return false;
      if (statusFilter !== 'all' && effectiveBucket(p, connected) !== statusFilter) return false;
      if (q) {
        const hay = `${p.name} ${p.desc} ${p.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [query, statusFilter, catFilter, connected]);

  // group visible by category, preserving the CATEGORIES order
  const grouped = useMemo(() => {
    return CATEGORIES.map((c) => ({
      ...c,
      platforms: visible.filter((p) => p.category === c.key),
    })).filter((g) => g.platforms.length > 0);
  }, [visible]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* header */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Integrations
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">第三方集成</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          连接你的店铺、广告、支付与 AI 服务,让 LinkFox 真正成为你的运营中枢
        </p>

        {/* count chips */}
        <div className="mt-5 flex flex-wrap items-center gap-2 text-[11px]">
          <CountChip label="全部" value={counts.total} active={statusFilter === 'all'}
            onClick={() => setStatusFilter('all')} tone="neutral" />
          <span className="text-ink-300">·</span>
          <CountChip label="已就绪" value={counts.ready} active={statusFilter === 'ready'}
            onClick={() => setStatusFilter('ready')} tone="success" />
          <span className="text-ink-300">·</span>
          <CountChip label="待配置" value={counts.pending} active={statusFilter === 'pending'}
            onClick={() => setStatusFilter('pending')} tone="warn" />
          <span className="text-ink-300">·</span>
          <CountChip label="敬请期待" value={counts.soon} active={statusFilter === 'soon'}
            onClick={() => setStatusFilter('soon')} tone="muted" />
        </div>
      </div>

      {/* success banner */}
      {justPlatform && (
        <div className="mb-6 px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-700 flex items-center gap-2 animate-fade-up">
          <span aria-hidden>✓</span>
          <span>{justPlatform.name} 已成功连接</span>
        </div>
      )}

      {/* search + category chips */}
      <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:w-80">
          <input
            type="search"
            placeholder="搜索平台..."
            aria-label="搜索平台"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">⌕</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <CatChip label="全部" active={catFilter === 'all'} onClick={() => setCatFilter('all')} />
          {CATEGORIES.map((c) => (
            <CatChip key={c.key} label={c.label}
              active={catFilter === c.key}
              onClick={() => setCatFilter(c.key)} />
          ))}
        </div>
      </div>

      {/* sections */}
      {grouped.length === 0 ? (
        <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
          <div className="text-4xl mb-3" aria-hidden>⌕</div>
          <div className="font-serif text-lg text-ink-900 mb-1">没找到匹配的平台</div>
          <div className="text-sm text-ink-500 mb-5">
            {query ? <>「{query}」暂未在已支持/规划中的集成里出现。</> : '当前筛选下没有平台。'}
          </div>
          <button
            onClick={() => { setQuery(''); setStatusFilter('all'); setCatFilter('all'); }}
            className="px-4 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-400 rounded-lg text-sm text-ink-700"
          >
            清除筛选
          </button>
        </div>
      ) : (
        grouped.map((g) => (
          <section key={g.key} className="mb-10">
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="font-serif text-lg text-ink-900 tracking-tightish">{g.label}</h2>
              <span className="text-[11px] text-ink-400">
                {g.platforms.filter((p) => effectiveBucket(p, connected) === 'ready').length}
                <span className="mx-0.5">/</span>
                {g.platforms.length} 已就绪
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {g.platforms.map((p) => (
                <PlatformCard key={p.id} platform={p} connected={!!connected[p.id]} />
              ))}
            </div>
          </section>
        ))
      )}

      {/* footer fallback */}
      <div className="mt-12 bg-cream-200/60 border border-cream-400 rounded-xl p-5">
        <p className="text-sm font-medium text-ink-800 mb-1">没看到你需要的平台?</p>
        <p className="text-xs text-ink-500 leading-relaxed">
          未连接的平台会自动使用演示数据,Agent 调用 product_research / amazon-catalog / tiktok-products
          会 fallback 到带 <code className="text-[10px] bg-cream-100 px-1 rounded">mock: true</code> 标记的模拟数据,不会拒绝服务 ——
          <a className="text-claude-orange hover:text-claude-600 underline underline-offset-2 ml-1"
             href="mailto:hello@linkfox.app?subject=希望支持新的平台">
            告诉我们你最需要哪个
          </a>
          。
        </p>
      </div>
    </main>
  );
}

/* ──────────────── helpers / sub-components ──────────────── */

// bucket used by count chips & status filter
function effectiveBucket(
  p: Platform,
  connected: Record<string, boolean>,
): 'ready' | 'pending' | 'soon' {
  if (p.status === 'soon') return 'soon';
  if (p.status === 'live') {
    if (connected[p.id]) return 'ready';
    return 'pending';
  }
  if (p.status === 'env') {
    // service wiring exists in code; treat as ready from the user's perspective.
    // Owner is responsible for providing the actual credentials in .env.
    return 'ready';
  }
  // scaffold
  return 'pending';
}

function CountChip({
  label, value, active, onClick, tone,
}: {
  label: string; value: number; active: boolean;
  onClick: () => void;
  tone: 'neutral' | 'success' | 'warn' | 'muted';
}) {
  const palette =
    tone === 'success' ? 'text-emerald-700'
    : tone === 'warn'  ? 'text-amber-700'
    : tone === 'muted' ? 'text-ink-500'
    : 'text-ink-700';
  return (
    <button
      onClick={onClick}
      className={[
        'inline-flex items-center gap-1 px-2.5 py-1 rounded-full border transition-colors',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : `bg-white border-cream-400 hover:border-ink-300 ${palette}`,
      ].join(' ')}
    >
      <span>{label}</span>
      <span className={active ? 'opacity-80' : 'opacity-60'}>{value}</span>
    </button>
  );
}

function CatChip({
  label, active, onClick,
}: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={[
        'px-3 py-1.5 text-xs rounded-full border font-medium transition-colors',
        'focus:outline-none focus-visible:shadow-ringClaude',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400 hover:bg-cream-50',
      ].join(' ')}
    >
      {label}
    </button>
  );
}

function StatusBadge({
  platform, connected,
}: { platform: Platform; connected: boolean }) {
  if (platform.status === 'live' && platform.authorizeUrl) {
    if (connected) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-emerald-50 text-emerald-700 border-emerald-200">
          <span className="relative inline-flex w-1.5 h-1.5">
            <span className="absolute inline-flex w-full h-full rounded-full bg-emerald-500 opacity-75 animate-ping" />
            <span className="relative inline-flex w-1.5 h-1.5 rounded-full bg-emerald-500" />
          </span>
          已连接
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-cream-200 text-ink-600 border-cream-400">
        <span className="w-1.5 h-1.5 rounded-full bg-ink-300" /> 未连接
      </span>
    );
  }
  if (platform.status === 'env') {
    return (
      <span
        title="服务集成在代码中已启用;具体凭据由站点 Owner 在 .env 中配置"
        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-claude-50 text-claude-700 border-claude-200"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-claude-orange" /> 服务已启用
      </span>
    );
  }
  if (platform.status === 'scaffold') {
    return (
      <span
        title={platform.scaffoldHint ?? '后端返回演示数据,生产 SDK 待接入'}
        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-amber-50 text-amber-700 border-amber-200"
      >
        <span aria-hidden>⚙</span> Mock 数据
      </span>
    );
  }
  // soon
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-cream-100 text-ink-500 border-cream-400 opacity-80">
      <span aria-hidden>✦</span> 敬请期待
    </span>
  );
}

function PlatformCard({
  platform, connected,
}: { platform: Platform; connected: boolean }) {
  const [region, setRegion] = useState<string>(platform.regions?.[0]?.id ?? '');
  const isSoon = platform.status === 'soon';

  return (
    <div
      className={[
        'group relative bg-white border border-cream-400 rounded-2xl p-5 flex flex-col min-h-[208px]',
        'transition-all duration-200',
        isSoon
          ? 'opacity-75'
          : 'hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5',
      ].join(' ')}
    >
      {/* top row: icon + status badge */}
      <div className="flex items-start justify-between mb-4">
        <div
          className="w-11 h-11 rounded-lg flex items-center justify-center font-serif text-base text-white shadow-soft"
          style={{ backgroundColor: platform.color }}
          aria-hidden
        >
          {platform.icon}
        </div>
        <StatusBadge platform={platform} connected={connected} />
      </div>

      {/* title + desc */}
      <div className="mb-4 flex-1">
        <h3 className="font-serif text-base text-ink-900 mb-1 tracking-tightish">
          {platform.name}
        </h3>
        <p className="text-xs text-ink-500 leading-relaxed line-clamp-2">{platform.desc}</p>
      </div>

      {/* region selector — Amazon / TikTok only, only when not yet connected */}
      {platform.regions && platform.status === 'live' && !connected && (
        <div className="mb-3">
          <select
            aria-label={`${platform.name} 市场`}
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-700 focus:outline-none focus:bg-white focus:shadow-ringClaude"
          >
            {platform.regions.map((r) => (
              <option key={r.id} value={r.id}>{r.label}</option>
            ))}
          </select>
        </div>
      )}

      {/* CTA + env hint */}
      <div className="flex items-center justify-between gap-2 pt-3 border-t border-cream-200">
        <PlatformCTA platform={platform} connected={connected} region={region} />
        {platform.envHint && (
          <span
            className="text-[10px] text-ink-400 font-mono truncate max-w-[55%]"
            title={platform.envHint}
          >
            {platform.envHint}
          </span>
        )}
      </div>

      {/* hover accent underline — dashboard tile parity */}
      {!isSoon && (
        <div
          aria-hidden
          className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
        />
      )}
    </div>
  );
}

function PlatformCTA({
  platform, connected, region,
}: { platform: Platform; connected: boolean; region: string }) {
  // SOON — mailto link, never disabled (it's a link, not a button)
  if (platform.status === 'soon') {
    const subject = encodeURIComponent(platform.mailtoSubject ?? `希望支持 ${platform.name}`);
    return (
      <a
        href={`mailto:hello@linkfox.app?subject=${subject}`}
        className="text-xs text-ink-500 hover:text-claude-orange underline underline-offset-2"
      >
        提交需求 →
      </a>
    );
  }

  // SCAFFOLD
  if (platform.status === 'scaffold') {
    if (platform.internalHref) {
      return (
        <a
          href={platform.internalHref}
          className="inline-flex items-center px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs rounded-lg font-medium"
        >
          {platform.internalCta ?? '查看演示'}
        </a>
      );
    }
    return (
      <button
        type="button"
        disabled
        title={platform.scaffoldHint ?? 'SDK 待接入'}
        className="inline-flex items-center px-3 py-1.5 bg-cream-100 text-ink-400 border border-cream-400 text-xs rounded-lg cursor-not-allowed opacity-60"
      >
        即将开放
      </button>
    );
  }

  // ENV-only (Stripe / Anthropic / DeepSeek / Slack / Email)
  if (platform.status === 'env') {
    if (platform.internalHref) {
      // Stripe → /settings/subscription
      return (
        <a
          href={platform.internalHref}
          className="inline-flex items-center px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium"
        >
          {platform.internalCta ?? '打开'} →
        </a>
      );
    }
    // no per-tenant CTA: env-driven service. Owner provisions in .env at deploy.
    return (
      <span className="text-[11px] text-ink-500" title="由站点 Owner 在 .env 配置;无需用户操作">
        Owner 在 .env 配置
      </span>
    );
  }

  // LIVE OAuth (Amazon / TikTok)
  if (platform.status === 'live' && platform.authorizeUrl) {
    if (connected) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
          <span className="w-1 h-1 rounded-full bg-emerald-500" />
          已生效 · 数据同步中
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={() => connectOAuth(platform, region)}
        className="inline-flex items-center px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium"
      >
        连接 →
      </button>
    );
  }

  return null;
}

function connectOAuth(platform: Platform, region: string) {
  const token = getToken();
  if (!token) { toast.error('请先登录'); return; }
  if (!platform.authorizeUrl) return;
  const base = platform.authorizeUrl(region || (platform.regions?.[0]?.id ?? 'US'));
  // existing convention: ?marketplace=...&token=...  /  ?region=...&token=...
  const sep = base.includes('?') ? '&' : '?';
  window.location.href = `${base}${sep}token=${encodeURIComponent(token)}`;
}
