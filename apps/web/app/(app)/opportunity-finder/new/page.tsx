'use client';

import { Suspense, useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { request } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/**
 * 新建扫描 Wizard (4 steps)
 *
 *  1) 种子: 关键词 / 品类 (二选一)
 *  2) 市场 + ASIN 数量上限
 *  3) 高级过滤: 价格区间 / BSR / 评论数 / 最低评分
 *  4) 预览估算 → 提交
 *
 * 风格遵循 /settings/integrations: cream/ink/claude-orange tokens,
 * Suspense 包外壳, toast 反馈。
 */

type SeedKind = 'keyword' | 'category';

const MARKETPLACES = [
  { id: 'US', label: 'US · 美国', share: 0.55 },
  { id: 'UK', label: 'UK · 英国', share: 0.12 },
  { id: 'DE', label: 'DE · 德国', share: 0.18 },
  { id: 'JP', label: 'JP · 日本', share: 0.15 },
];

const STEPS = [
  { idx: 1, title: '种子', desc: '关键词或品类' },
  { idx: 2, title: '市场', desc: '目标市场 + ASIN 上限' },
  { idx: 3, title: '过滤', desc: '价格 / BSR / 评论' },
  { idx: 4, title: '预览', desc: '确认后提交' },
];

export default function NewScanPage() {
  return (
    <Suspense fallback={null}>
      <NewScanInner />
    </Suspense>
  );
}

function NewScanInner() {
  const router = useRouter();
  const [step, setStep] = useState<number>(1);
  const [submitting, setSubmitting] = useState(false);

  // step 1
  const [seedKind, setSeedKind] = useState<SeedKind>('keyword');
  const [seedQuery, setSeedQuery] = useState('');
  const [category, setCategory] = useState('');

  // step 2
  const [marketplace, setMarketplace] = useState('US');
  const [maxAsins, setMaxAsins] = useState<number>(60);

  // step 3
  const [priceMin, setPriceMin] = useState<string>('');
  const [priceMax, setPriceMax] = useState<string>('');
  const [maxReviews, setMaxReviews] = useState<string>('');
  const [minRating, setMinRating] = useState<string>('');
  const [maxBsr, setMaxBsr] = useState<string>('');
  const [minRevenue, setMinRevenue] = useState<string>('');

  /* ────────────── validation ────────────── */
  const step1Valid = useMemo(() => {
    if (seedKind === 'keyword') return seedQuery.trim().length >= 2;
    return category.trim().length >= 2;
  }, [seedKind, seedQuery, category]);

  const step2Valid = useMemo(
    () => marketplace.length > 0 && maxAsins >= 10 && maxAsins <= 200,
    [marketplace, maxAsins],
  );

  const step3Valid = useMemo(() => {
    const pmin = priceMin === '' ? null : Number(priceMin);
    const pmax = priceMax === '' ? null : Number(priceMax);
    if (pmin != null && (Number.isNaN(pmin) || pmin < 0)) return false;
    if (pmax != null && (Number.isNaN(pmax) || pmax < 0)) return false;
    if (pmin != null && pmax != null && pmin > pmax) return false;
    if (minRating !== '') {
      const r = Number(minRating);
      if (Number.isNaN(r) || r < 0 || r > 5) return false;
    }
    return true;
  }, [priceMin, priceMax, minRating]);

  const canAdvance = step === 1 ? step1Valid : step === 2 ? step2Valid : step === 3 ? step3Valid : true;

  /* ────────────── filters payload ────────────── */
  const filtersPayload = useMemo(() => {
    const f: Record<string, number> = {};
    if (priceMin !== '') f.priceMinCents = Math.round(Number(priceMin) * 100);
    if (priceMax !== '') f.priceMaxCents = Math.round(Number(priceMax) * 100);
    if (maxReviews !== '') f.maxReviews = Number(maxReviews);
    if (minRating !== '') f.minRating = Number(minRating);
    if (minRevenue !== '') f.minRevenueCents = Math.round(Number(minRevenue) * 100);
    if (maxAsins && maxAsins !== 60) f.maxAsins = maxAsins;
    return f;
  }, [priceMin, priceMax, maxReviews, minRating, minRevenue, maxAsins]);

  /* ────────────── submit ────────────── */
  const submit = useCallback(async () => {
    if (!step1Valid) { toast.error('请填写种子词或品类'); setStep(1); return; }
    setSubmitting(true);
    try {
      const res = await request<{ scan: { id: string } }>('/opportunity-finder/scans', {
        method: 'POST',
        body: JSON.stringify({
          seedQuery: seedKind === 'keyword' ? seedQuery.trim() : undefined,
          category: seedKind === 'category' ? category.trim() : undefined,
          marketplace,
          filters: filtersPayload,
        }),
      });
      toast.success('扫描已提交,正在分析…');
      if (res?.scan?.id) {
        router.replace(`/opportunity-finder/scans/${res.scan.id}`);
      } else {
        router.replace('/opportunity-finder');
      }
    } catch (e: any) {
      toast.error(e?.message ?? '提交失败');
    } finally {
      setSubmitting(false);
    }
  }, [step1Valid, seedKind, seedQuery, category, marketplace, filtersPayload, router]);

  /* ────────────── render ────────────── */
  return (
    <main className="px-6 sm:px-10 py-12 max-w-3xl mx-auto">
      {/* breadcrumb */}
      <div className="mb-4 flex items-center gap-2 text-xs text-ink-500">
        <a href="/opportunity-finder" className="hover:text-claude-orange">选品机会发现</a>
        <span className="text-ink-300">/</span>
        <span className="text-ink-700">新建扫描</span>
      </div>

      <div className="mb-6">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          New Scan
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">新建选品扫描</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          四步完成 · AI 会自动聚类 niche 并打分 · 全过程异步,可随时查看进度
        </p>
      </div>

      {/* step indicator */}
      <StepIndicator current={step} onJump={(s) => { if (s < step) setStep(s); }} />

      {/* card */}
      <div className="mt-6 bg-white border border-cream-400 rounded-2xl shadow-soft overflow-hidden">
        {step === 1 && (
          <Step1
            seedKind={seedKind} setSeedKind={setSeedKind}
            seedQuery={seedQuery} setSeedQuery={setSeedQuery}
            category={category} setCategory={setCategory}
          />
        )}
        {step === 2 && (
          <Step2
            marketplace={marketplace} setMarketplace={setMarketplace}
            maxAsins={maxAsins} setMaxAsins={setMaxAsins}
          />
        )}
        {step === 3 && (
          <Step3
            priceMin={priceMin} setPriceMin={setPriceMin}
            priceMax={priceMax} setPriceMax={setPriceMax}
            maxReviews={maxReviews} setMaxReviews={setMaxReviews}
            minRating={minRating} setMinRating={setMinRating}
            maxBsr={maxBsr} setMaxBsr={setMaxBsr}
            minRevenue={minRevenue} setMinRevenue={setMinRevenue}
          />
        )}
        {step === 4 && (
          <Step4
            seedKind={seedKind}
            seedQuery={seedQuery}
            category={category}
            marketplace={marketplace}
            maxAsins={maxAsins}
            filters={filtersPayload}
            priceMin={priceMin} priceMax={priceMax}
            maxReviews={maxReviews} minRating={minRating}
            maxBsr={maxBsr} minRevenue={minRevenue}
          />
        )}

        {/* footer nav */}
        <div className="px-6 py-4 bg-cream-50 border-t border-cream-200 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            disabled={step === 1 || submitting}
            className="px-4 py-2 text-sm text-ink-700 hover:text-ink-900 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            ← 上一步
          </button>
          <div className="text-[11px] text-ink-500">
            第 <span className="text-ink-800 font-medium">{step}</span> / {STEPS.length} 步
          </div>
          {step < STEPS.length ? (
            <button
              type="button"
              onClick={() => {
                if (!canAdvance) {
                  if (step === 1) toast.error('请至少填写种子词或品类(≥2 字符)');
                  else if (step === 2) toast.error('请确认市场与 ASIN 上限');
                  else if (step === 3) toast.error('过滤条件格式有误');
                  return;
                }
                setStep((s) => Math.min(STEPS.length, s + 1));
              }}
              disabled={!canAdvance}
              className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              下一步 →
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={submitting}
              className="inline-flex items-center px-4 py-2 bg-claude-orange hover:bg-claude-600 text-white text-sm rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? '提交中…' : '开始扫描 ✓'}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

/* ──────────────── step indicator ──────────────── */

function StepIndicator({ current, onJump }: { current: number; onJump: (s: number) => void }) {
  return (
    <div className="flex items-center">
      {STEPS.map((s, i) => {
        const state: 'done' | 'active' | 'todo' =
          current > s.idx ? 'done' : current === s.idx ? 'active' : 'todo';
        const isClickable = state === 'done';
        return (
          <div key={s.idx} className="flex items-center flex-1">
            <button
              type="button"
              onClick={() => isClickable && onJump(s.idx)}
              disabled={!isClickable}
              className={[
                'flex items-center gap-2 px-2 py-1 rounded-md',
                isClickable ? 'cursor-pointer hover:bg-cream-100' : 'cursor-default',
              ].join(' ')}
            >
              <span className={[
                'w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium border transition-colors',
                state === 'done'   ? 'bg-claude-orange text-white border-claude-orange' :
                state === 'active' ? 'bg-ink-900 text-cream-50 border-ink-900' :
                                     'bg-white text-ink-400 border-cream-400',
              ].join(' ')}>
                {state === 'done' ? '✓' : s.idx}
              </span>
              <span className="hidden sm:block text-left">
                <div className={[
                  'text-xs font-medium',
                  state === 'todo' ? 'text-ink-400' : 'text-ink-800',
                ].join(' ')}>{s.title}</div>
                <div className="text-[10px] text-ink-500">{s.desc}</div>
              </span>
            </button>
            {i < STEPS.length - 1 && (
              <div className={[
                'flex-1 h-px mx-1 sm:mx-3',
                current > s.idx ? 'bg-claude-orange' : 'bg-cream-300',
              ].join(' ')} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ──────────────── step bodies ──────────────── */

function Step1({
  seedKind, setSeedKind,
  seedQuery, setSeedQuery,
  category, setCategory,
}: {
  seedKind: SeedKind; setSeedKind: (k: SeedKind) => void;
  seedQuery: string; setSeedQuery: (v: string) => void;
  category: string; setCategory: (v: string) => void;
}) {
  return (
    <div className="p-6 sm:p-8">
      <h2 className="font-serif text-xl text-ink-900 tracking-tightish mb-1">选择种子</h2>
      <p className="text-sm text-ink-500 mb-6">
        AI 会以你提供的种子为起点,挖出潜力 niche。关键词更精确,品类更宽泛。
      </p>

      <div className="flex items-center gap-2 mb-4">
        <SegToggle
          options={[
            { id: 'keyword', label: '关键词' },
            { id: 'category', label: '品类' },
          ]}
          value={seedKind}
          onChange={(v) => setSeedKind(v as SeedKind)}
        />
      </div>

      {seedKind === 'keyword' ? (
        <FieldBlock label="种子关键词" hint='示例: "yoga mat" / "wireless earbuds"'>
          <input
            type="text"
            placeholder='e.g. "yoga mat"'
            aria-label="种子关键词"
            value={seedQuery}
            onChange={(e) => setSeedQuery(e.target.value)}
            className="w-full px-3 py-2.5 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            autoFocus
          />
        </FieldBlock>
      ) : (
        <FieldBlock label="品类" hint="示例: kitchen-gadgets / pet-supplies / home-decor">
          <input
            type="text"
            placeholder="e.g. kitchen-gadgets"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full px-3 py-2.5 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            autoFocus
          />
        </FieldBlock>
      )}

      <div className="mt-6 p-4 bg-cream-50 border border-cream-200 rounded-lg text-xs text-ink-600 leading-relaxed">
        <strong className="text-ink-800">提示:</strong> 关键词扫描会基于 Amazon Search 抓取相关 ASIN,
        然后让 LLM 聚类。建议从你最熟悉的细分赛道入手,而不是 "phone case" 这种过宽的词。
      </div>
    </div>
  );
}

function Step2({
  marketplace, setMarketplace,
  maxAsins, setMaxAsins,
}: {
  marketplace: string; setMarketplace: (v: string) => void;
  maxAsins: number; setMaxAsins: (v: number) => void;
}) {
  return (
    <div className="p-6 sm:p-8">
      <h2 className="font-serif text-xl text-ink-900 tracking-tightish mb-1">目标市场</h2>
      <p className="text-sm text-ink-500 mb-6">
        选择要分析的 Amazon 站点,以及单次扫描的 ASIN 抓取上限。
      </p>

      <FieldBlock label="目标市场">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {MARKETPLACES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMarketplace(m.id)}
              className={[
                'px-3 py-3 rounded-lg border text-sm font-medium transition-all text-center',
                marketplace === m.id
                  ? 'bg-ink-900 text-cream-50 border-ink-900 shadow-soft'
                  : 'bg-white text-ink-700 border-cream-400 hover:border-ink-300 hover:bg-cream-50',
              ].join(' ')}
            >
              <div>{m.label.split(' · ')[0]}</div>
              <div className="text-[10px] opacity-70 mt-0.5">{m.label.split(' · ')[1]}</div>
            </button>
          ))}
        </div>
      </FieldBlock>

      <FieldBlock label={`ASIN 抓取上限: ${maxAsins}`} hint="10 – 200 · 越多越准但耗时越长">
        <input
          type="range"
          min="10"
          max="200"
          step="10"
          value={maxAsins}
          onChange={(e) => setMaxAsins(Number(e.target.value))}
          className="w-full accent-claude-orange"
        />
        <div className="flex items-center justify-between text-[10px] text-ink-500 mt-1 font-mono">
          <span>10</span><span>50</span><span>100</span><span>150</span><span>200</span>
        </div>
      </FieldBlock>

      <div className="mt-4 grid grid-cols-3 gap-3 text-center">
        <EstChip label="预计耗时" value={`~${Math.max(1, Math.round(maxAsins / 30))} 分钟`} />
        <EstChip label="预计 niche" value={`2 – 5 个`} />
        <EstChip label="LLM 调用" value={`~1 次`} />
      </div>
    </div>
  );
}

function Step3({
  priceMin, setPriceMin,
  priceMax, setPriceMax,
  maxReviews, setMaxReviews,
  minRating, setMinRating,
  maxBsr, setMaxBsr,
  minRevenue, setMinRevenue,
}: {
  priceMin: string; setPriceMin: (v: string) => void;
  priceMax: string; setPriceMax: (v: string) => void;
  maxReviews: string; setMaxReviews: (v: string) => void;
  minRating: string; setMinRating: (v: string) => void;
  maxBsr: string; setMaxBsr: (v: string) => void;
  minRevenue: string; setMinRevenue: (v: string) => void;
}) {
  return (
    <div className="p-6 sm:p-8">
      <h2 className="font-serif text-xl text-ink-900 tracking-tightish mb-1">高级过滤 (可选)</h2>
      <p className="text-sm text-ink-500 mb-6">
        所有字段都是可选的,留空即不限。设置过严可能会导致没有结果。
      </p>

      <div className="space-y-5">
        <FieldBlock label="价格区间 USD">
          <div className="flex items-center gap-3">
            <input
              type="number"
              placeholder="最低 e.g. 10"
              value={priceMin}
              onChange={(e) => setPriceMin(e.target.value)}
              className="flex-1 px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
            <span className="text-ink-400">—</span>
            <input
              type="number"
              placeholder="最高 e.g. 80"
              value={priceMax}
              onChange={(e) => setPriceMax(e.target.value)}
              className="flex-1 px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </div>
        </FieldBlock>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FieldBlock label="最多评论数" hint="评论越少越好做">
            <input
              type="number"
              placeholder="500"
              value={maxReviews}
              onChange={(e) => setMaxReviews(e.target.value)}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FieldBlock>
          <FieldBlock label="最低评分 0-5" hint="过滤烂品类">
            <input
              type="number"
              step="0.1" min="0" max="5"
              placeholder="3.5"
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FieldBlock>
          <FieldBlock label="最大 BSR" hint="排名越小越畅销">
            <input
              type="number"
              placeholder="50000"
              value={maxBsr}
              onChange={(e) => setMaxBsr(e.target.value)}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FieldBlock>
          <FieldBlock label="最低估算月营收 USD" hint="低于此值的 niche 丢弃">
            <input
              type="number"
              placeholder="10000"
              value={minRevenue}
              onChange={(e) => setMinRevenue(e.target.value)}
              className="w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:bg-white focus:shadow-ringClaude"
            />
          </FieldBlock>
        </div>
      </div>

      <div className="mt-6 p-4 bg-cream-50 border border-cream-200 rounded-lg text-xs text-ink-600 leading-relaxed">
        <strong className="text-ink-800">提示:</strong> 想做轻量铺货,试试 <code className="text-[11px] bg-white border border-cream-300 px-1 rounded">最多评论 500 + 价格 10-50</code>;
        想找蓝海,加上 <code className="text-[11px] bg-white border border-cream-300 px-1 rounded">最低营收 5000</code>。
      </div>
    </div>
  );
}

function Step4({
  seedKind, seedQuery, category, marketplace, maxAsins, filters,
  priceMin, priceMax, maxReviews, minRating, maxBsr, minRevenue,
}: {
  seedKind: SeedKind;
  seedQuery: string; category: string;
  marketplace: string;
  maxAsins: number;
  filters: Record<string, number>;
  priceMin: string; priceMax: string;
  maxReviews: string; minRating: string;
  maxBsr: string; minRevenue: string;
}) {
  const filterRows = useMemo(() => {
    const rows: Array<{ label: string; value: string }> = [];
    if (priceMin !== '' || priceMax !== '') {
      rows.push({
        label: '价格区间',
        value: `${priceMin || '0'} – ${priceMax || '∞'} USD`,
      });
    }
    if (maxReviews !== '') rows.push({ label: '最多评论数', value: maxReviews });
    if (minRating !== '') rows.push({ label: '最低评分', value: `${minRating} / 5` });
    if (maxBsr !== '') rows.push({ label: '最大 BSR', value: maxBsr });
    if (minRevenue !== '') rows.push({ label: '最低月营收', value: `${minRevenue} USD` });
    return rows;
  }, [priceMin, priceMax, maxReviews, minRating, maxBsr, minRevenue]);

  const subject = seedKind === 'keyword' ? seedQuery.trim() : category.trim();

  return (
    <div className="p-6 sm:p-8">
      <h2 className="font-serif text-xl text-ink-900 tracking-tightish mb-1">确认并提交</h2>
      <p className="text-sm text-ink-500 mb-6">
        检查无误后点击 <strong className="text-ink-800">开始扫描</strong>。任务异步执行,
        通常 1-3 分钟出结果。
      </p>

      <div className="space-y-3">
        <SummaryRow label="种子" value={
          <>
            <span className="inline-flex items-center px-2 py-0.5 text-[10px] rounded-full bg-claude-50 border border-claude-200 text-claude-700 mr-2">
              {seedKind === 'keyword' ? '关键词' : '品类'}
            </span>
            <span className="font-medium text-ink-900">{subject || '(空)'}</span>
          </>
        } />
        <SummaryRow label="市场" value={
          <span className="font-medium text-ink-900">{marketplace}</span>
        } />
        <SummaryRow label="ASIN 上限" value={
          <span className="font-mono text-ink-900">{maxAsins}</span>
        } />
        <SummaryRow label="高级过滤" value={
          filterRows.length === 0 ? (
            <span className="text-ink-400 italic">无</span>
          ) : (
            <ul className="space-y-1">
              {filterRows.map((r, i) => (
                <li key={i} className="text-xs text-ink-700 flex items-center gap-2">
                  <span className="text-ink-500 w-24 inline-block">{r.label}</span>
                  <span className="font-mono">{r.value}</span>
                </li>
              ))}
            </ul>
          )
        } />
      </div>

      <div className="mt-6 p-4 bg-claude-50 border border-claude-200 rounded-lg flex items-start gap-3">
        <span className="text-claude-orange text-lg leading-none" aria-hidden>◎</span>
        <div className="text-xs text-claude-700 leading-relaxed">
          预计耗时 <strong>~{Math.max(1, Math.round(maxAsins / 30))} 分钟</strong>。
          扫描过程消耗 LLM 余额(约 1 次 sonnet 调用)。完成后会自动跳转到详情页。
        </div>
      </div>

      {/* hidden debug — raw payload */}
      <details className="mt-4">
        <summary className="text-[11px] text-ink-400 cursor-pointer hover:text-ink-600">
          查看原始请求 payload
        </summary>
        <pre className="mt-2 text-[10px] bg-cream-50 border border-cream-200 rounded p-3 overflow-x-auto text-ink-700">
{JSON.stringify({
  seedQuery: seedKind === 'keyword' ? subject : undefined,
  category: seedKind === 'category' ? subject : undefined,
  marketplace,
  filters,
}, null, 2)}
        </pre>
      </details>
    </div>
  );
}

/* ──────────────── tiny shared widgets ──────────────── */

function FieldBlock({
  label, hint, children,
}: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <div className="flex items-baseline justify-between mb-1.5">
        <label className="text-xs font-medium text-ink-700">{label}</label>
        {hint && <span className="text-[10px] text-ink-400">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function SegToggle<T extends string>({
  options, value, onChange,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex p-1 bg-cream-100 border border-cream-300 rounded-lg">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          className={[
            'px-4 py-1.5 text-xs rounded-md font-medium transition-colors',
            value === o.id
              ? 'bg-white text-ink-900 shadow-soft'
              : 'text-ink-500 hover:text-ink-800',
          ].join(' ')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function EstChip({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-cream-50 border border-cream-200 rounded-lg py-2">
      <div className="text-sm font-medium text-ink-800">{value}</div>
      <div className="text-[10px] text-ink-500 uppercase tracking-eyebrow mt-0.5">{label}</div>
    </div>
  );
}

function SummaryRow({
  label, value,
}: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start gap-4 p-3 bg-cream-50 border border-cream-200 rounded-lg">
      <div className="text-[10px] text-ink-500 uppercase tracking-eyebrow w-20 shrink-0 pt-1">{label}</div>
      <div className="flex-1 min-w-0 text-sm">{value}</div>
    </div>
  );
}
