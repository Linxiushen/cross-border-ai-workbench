'use client';

/**
 * 品类调研 —— 项目详情 / 流水线控制台。
 * 采集→合并→富化→分析 四阶段：每阶段一个动作按钮 + 进度统计；分析后出图（recharts）+ 标签宽表导出。
 * 采集/富化是后台任务，这里轮询 GET projects/:id 看 stats 进度。
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api, ApiError, type CrProjectDetail, type CrRecord, type CrReportData } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { Button, Card, Skeleton, EmptyState } from '@/components/ui/primitives';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';

const ReportCharts = dynamic(() => import('../_charts/report-charts').then((m) => m.ReportCharts), {
  ssr: false,
  loading: () => <Skeleton className="h-72 w-full" />,
});

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿', ingesting: '采集中', ingested: '已采集', merged: '已合并',
  enriching: '富化中', paused: '已暂停（余额不足）', analyzed: '已富化', done: '已完成', failed: '失败',
};

function num(n?: number | null): string {
  return (n ?? 0).toLocaleString('en-US');
}
function pct(a: number, b: number): number {
  return b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0;
}

// 示例快照 JSON（用户可见、可编辑后再提交）—— 数据源未接入时跑通流水线用。明确标注为示例。
const SAMPLE_SNAPSHOTS = JSON.stringify(
  [
    { asin: 'B0SAMPLE01', yearMonth: '2026-04', rank: 1, brand: 'Acme', title: '6-Drawer Dresser White', price: 189.99, monthlyUnits: 320, monthlyRevenue: 60796, listingDate: '2023-02-10', detailUrl: 'https://www.amazon.com/dp/B0SAMPLE01', attributes: { material: 'Engineered Wood/MDF' } },
    { asin: 'B0SAMPLE01', yearMonth: '2026-05', rank: 1, brand: 'Acme', title: '6-Drawer Dresser White', price: 189.99, monthlyUnits: 360, monthlyRevenue: 68396, listingDate: '2023-02-10', detailUrl: 'https://www.amazon.com/dp/B0SAMPLE01' },
    { asin: 'B0SAMPLE02', yearMonth: '2026-04', rank: 2, brand: 'Nidouillet', title: '5-Drawer Chest Grey', price: 129.99, monthlyUnits: 210, monthlyRevenue: 27298, listingDate: '2026-01-05', detailUrl: 'https://www.amazon.com/dp/B0SAMPLE02' },
    { asin: 'B0SAMPLE02', yearMonth: '2026-05', rank: 3, brand: 'Nidouillet', title: '5-Drawer Chest Grey', price: 129.99, monthlyUnits: 240, monthlyRevenue: 31198, listingDate: '2026-01-05', detailUrl: 'https://www.amazon.com/dp/B0SAMPLE02' },
  ],
  null,
  2,
);

function StageBar({ d }: { d: CrProjectDetail }) {
  const s = d.stats;
  const stages = [
    { key: 'snapshots', label: '采集', value: s.snapshots, hint: '月度快照' },
    { key: 'records', label: '合并', value: s.records, hint: '唯一 ASIN' },
    { key: 'enriched', label: '富化', value: s.enriched, hint: `/ ${num(s.records)} 已打标` },
    { key: 'reports', label: '分析', value: s.reports, hint: '报告数' },
  ];
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {stages.map((st) => (
        <div key={st.key} className="rounded-xl border border-cream-400 bg-white p-4 shadow-soft">
          <div className="text-[11px] uppercase tracking-wider text-ink-400">{st.label}</div>
          <div className="font-serif text-2xl text-ink-900 mt-1">{num(st.value)}</div>
          <div className="text-[11px] text-ink-400 mt-0.5">{st.hint}</div>
          {st.key === 'enriched' && s.records > 0 && (
            <div className="mt-2 h-1.5 rounded-full bg-cream-200 overflow-hidden">
              <div className="h-full bg-claude-orange transition-all" style={{ width: `${pct(s.enriched, s.records)}%` }} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default function CategoryResearchDetailPage() {
  return (
    <Suspense fallback={<div className="max-w-6xl mx-auto px-4 md:px-8 py-8"><Skeleton className="h-40 w-full" /></div>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const params = useParams();
  const id = String(params.id);
  const [project, setProject] = useState<CrProjectDetail | null>(null);
  const [report, setReport] = useState<CrReportData | null>(null);
  const [records, setRecords] = useState<CrRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null); // 当前动作名
  const [tab, setTab] = useState<'report' | 'records'>('report');
  const [needsReviewOnly, setNeedsReviewOnly] = useState(false);
  const [snapOpen, setSnapOpen] = useState(false);
  const [snapText, setSnapText] = useState('');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadProject = useCallback(async () => {
    return api.crGetProject(id);
  }, [id]);

  const refresh = useCallback(async () => {
    try {
      const p = await loadProject();
      setProject(p);
      if (p.stats.reports > 0) {
        try {
          const r = await api.crReport(id);
          setReport(r.data);
        } catch { /* no report yet */ }
      }
    } catch (e: any) {
      toast.error(`加载失败: ${e?.message ?? e}`);
    }
  }, [id, loadProject]);

  const loadRecords = useCallback(async () => {
    try {
      setRecords(await api.crRecords(id, needsReviewOnly ? true : undefined));
    } catch (e: any) {
      toast.error(`记录加载失败: ${e?.message ?? e}`);
    }
  }, [id, needsReviewOnly]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await refresh();
      setLoading(false);
    })();
  }, [refresh]);

  useEffect(() => {
    if (tab === 'records') loadRecords();
  }, [tab, loadRecords]);

  // 后台任务轮询：采集/富化进行中时每 3s 刷新
  const active = !!project && (project.enriching || project.status === 'ingesting' || project.status === 'enriching');
  useEffect(() => {
    if (active) {
      pollRef.current = setInterval(() => { refresh(); }, 3000);
      return () => { if (pollRef.current) clearInterval(pollRef.current); };
    }
  }, [active, refresh]);

  const run = useCallback(
    async (name: string, fn: () => Promise<any>, successMsg: string) => {
      setBusy(name);
      try {
        await fn();
        toast.success(successMsg);
        await refresh();
      } catch (e) {
        const msg = e instanceof ApiError ? e.message : String(e);
        toast.error(`${successMsg.replace(/(已|完成|启动).*/, '')}失败: ${msg}`);
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  const submitSnapshots = useCallback(async () => {
    let rows: any[];
    try {
      rows = JSON.parse(snapText);
      if (!Array.isArray(rows)) throw new Error('需要 JSON 数组');
    } catch (e: any) {
      toast.error(`JSON 解析失败: ${e?.message ?? e}`);
      return;
    }
    setBusy('snapshots');
    try {
      const r = await api.crAddSnapshots(id, rows, 'manual');
      toast.success(`已灌入 ${r.inserted} 条快照`);
      setSnapOpen(false);
      setSnapText('');
      await refresh();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : String(e);
      toast.error(`灌入失败: ${msg}`);
    } finally {
      setBusy(null);
    }
  }, [id, snapText, refresh]);

  const exportCsv = useCallback(async () => {
    setBusy('csv');
    try {
      const blob = await api.crExportCsv(id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `category-research-${id}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : String(e);
      toast.error(`导出失败: ${msg}`);
    } finally {
      setBusy(null);
    }
  }, [id]);

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (!project) {
    return (
      <div className="max-w-6xl mx-auto px-4 md:px-8 py-8">
        <Card className="p-2"><EmptyState icon="🚫" title="项目不存在或无权访问" action={<Link href="/category-research"><Button variant="secondary">返回列表</Button></Link>} /></Card>
      </div>
    );
  }

  const s = project.stats;
  const canMerge = s.snapshots > 0;
  const canEnrich = s.records > 0;
  const canAnalyze = s.records > 0;

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8">
      {/* 头部 */}
      <div className="flex items-start justify-between gap-4 mb-6">
        <div>
          <Link href="/category-research" className="text-xs text-ink-400 hover:text-claude-600">← 品类调研</Link>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 mt-1 font-semibold">{project.name}<span className="text-claude-orange">.</span></h1>
          <div className="flex flex-wrap items-center gap-2 mt-2 text-xs text-ink-500">
            <span className="px-2 py-0.5 rounded-full border border-cream-400 bg-white">{project.category}</span>
            <span className="px-2 py-0.5 rounded-full border border-cream-400 bg-white">{project.marketplace}</span>
            <span className="px-2 py-0.5 rounded-full border border-cream-400 bg-white">
              {STATUS_LABEL[project.status] ?? project.status}
              {active && <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />}
            </span>
            {project.config?.monthsBack ? <span className="text-ink-400">{project.config.monthsBack} 个月 · TOP {project.config.topN}</span> : null}
          </div>
        </div>
        <Button variant="ghost" onClick={refresh} disabled={!!busy}>刷新</Button>
      </div>

      {/* 阶段进度 */}
      <StageBar d={project} />

      {/* 流水线动作 */}
      <Card className="p-4 mt-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-ink-400 mr-1">流水线：</span>
          <Button size="sm" variant="secondary" onClick={() => setSnapOpen(true)} disabled={!!busy}>① 灌入快照</Button>
          <Button
            size="sm"
            variant="secondary"
            loading={busy === 'ingest'}
            disabled={!!busy}
            onClick={() => run('ingest', () => api.crIngest(id), '采集已启动')}
            title="走预留数据源（卖家精灵）；未接入会失败，请用「灌入快照」"
          >① 采集（数据源）</Button>
          <span className="text-ink-300">›</span>
          <Button size="sm" loading={busy === 'merge'} disabled={!!busy || !canMerge} onClick={() => run('merge', () => api.crMerge(id), '合并完成')}>② 合并</Button>
          <span className="text-ink-300">›</span>
          <Button
            size="sm"
            loading={busy === 'enrich'}
            disabled={!!busy || !canEnrich}
            onClick={() => run('enrich', () => api.crEnrich(id, { concurrency: 3, batchSize: 20 }), '富化已启动')}
            title="后台打标：浏览器抓详情 + Qwen-VL 识图 + LLM 抽取，按条计费"
          >③ 富化打标</Button>
          <span className="text-ink-300">›</span>
          <Button size="sm" loading={busy === 'analyze'} disabled={!!busy || !canAnalyze} onClick={() => run('analyze', () => api.crAnalyze(id), '分析完成')}>④ 分析出图</Button>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="ghost" loading={busy === 'csv'} disabled={!!busy || s.records === 0} onClick={exportCsv}>导出标签宽表 CSV</Button>
          </div>
        </div>
        {project.status === 'failed' && project.stats && (project.config as any)?.error == null && (
          <p className="text-xs text-rose-600 mt-2">上一次任务失败 —— 数据源未接入时请用「灌入快照」手动导入，再跑合并/富化/分析。</p>
        )}
        {project.status === 'paused' && (
          <p className="text-xs text-amber-600 mt-2">富化因余额不足暂停。充值后再次点击「富化打标」即可断点续跑。</p>
        )}
        {s.needsReview > 0 && (
          <p className="text-xs text-amber-600 mt-2">{s.needsReview} 条记录置信度低，建议人工校验（记录页可筛选）。</p>
        )}
      </Card>

      {/* Tab 切换 */}
      <div className="flex items-center gap-1 mt-6 border-b border-cream-300">
        {([['report', '分析报告'], ['records', `标签记录 (${num(s.records)})`]] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`px-4 py-2 text-sm -mb-px border-b-2 transition-colors ${
              tab === k ? 'border-claude-orange text-ink-900 font-medium' : 'border-transparent text-ink-500 hover:text-ink-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-5">
        {tab === 'report' ? (
          report ? (
            <ReportCharts data={report} />
          ) : (
            <Card className="p-2">
              <EmptyState
                icon="📈"
                title="还没有分析报告"
                hint={canAnalyze ? '点击上方「④ 分析出图」生成确定性聚合报告（趋势 / 集中度 / 市占 / 竞品）。' : '先灌入快照并合并，富化后即可分析出图。'}
                action={canAnalyze ? <Button loading={busy === 'analyze'} disabled={!!busy} onClick={() => run('analyze', () => api.crAnalyze(id), '分析完成')}>立即分析</Button> : undefined}
              />
            </Card>
          )
        ) : (
          <RecordsTable
            records={records}
            needsReviewOnly={needsReviewOnly}
            onToggleReview={() => setNeedsReviewOnly((v) => !v)}
          />
        )}
      </div>

      {/* 灌入快照 modal */}
      <ResponsiveModal open={snapOpen} onClose={() => setSnapOpen(false)} title="灌入月度快照" maxWidthClass="max-w-2xl">
        <ModalBody className="space-y-3">
          <p className="text-xs text-ink-500">
            粘贴 <code className="px-1 bg-cream-200 rounded">CategorySnapshotRow[]</code> JSON 数组（字段：asin、yearMonth、rank、brand、title、price、monthlyUnits、monthlyRevenue、detailUrl、listingDate…）。
            缺 asin / yearMonth 的行会被忽略；同「项目+ASIN+月」自动去重。
          </p>
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => setSnapText(SAMPLE_SNAPSHOTS)}>填入示例</Button>
          </div>
          <textarea
            value={snapText}
            onChange={(e) => setSnapText(e.target.value)}
            placeholder='[ { "asin": "B0...", "yearMonth": "2026-05", "price": 189.99, "monthlyUnits": 320, "monthlyRevenue": 60796 } ]'
            spellCheck={false}
            className="w-full h-64 px-3 py-2 font-mono text-xs bg-cream-50 border border-cream-400 rounded-lg focus:outline-none focus:border-claude-500 focus:bg-white focus:shadow-ringClaude"
          />
        </ModalBody>
        <ModalFooter>
          <Button variant="ghost" onClick={() => setSnapOpen(false)} disabled={busy === 'snapshots'}>取消</Button>
          <Button onClick={submitSnapshots} loading={busy === 'snapshots'} disabled={!snapText.trim()}>灌入</Button>
        </ModalFooter>
      </ResponsiveModal>
    </div>
  );
}

const TAG_STATUS_LABEL: Record<string, string> = {
  pending: '待处理', processing: '处理中', round1: '一轮', enriched: '已打标', partial: '部分', failed: '失败',
};
const TAG_STATUS_TONE: Record<string, string> = {
  pending: 'bg-cream-200 text-ink-500', processing: 'bg-sky-50 text-sky-700', round1: 'bg-violet-50 text-violet-700',
  enriched: 'bg-emerald-50 text-emerald-700', partial: 'bg-amber-50 text-amber-700', failed: 'bg-rose-50 text-rose-700',
};

function RecordsTable({
  records,
  needsReviewOnly,
  onToggleReview,
}: {
  records: CrRecord[];
  needsReviewOnly: boolean;
  onToggleReview: () => void;
}) {
  const summary = useMemo(() => {
    const total = records.length;
    const enriched = records.filter((r) => r.tagStatus === 'enriched').length;
    const review = records.filter((r) => r.needsReview).length;
    return { total, enriched, review };
  }, [records]);

  return (
    <Card className="p-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-cream-300">
        <div className="text-xs text-ink-500">
          共 {summary.total} 条 · 已打标 {summary.enriched} · 待校验 {summary.review}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer select-none">
          <input type="checkbox" checked={needsReviewOnly} onChange={onToggleReview} className="accent-claude-orange" />
          只看待校验
        </label>
      </div>
      {records.length === 0 ? (
        <div className="py-10"><EmptyState icon="🏷️" title="还没有记录" hint="灌入快照并「合并」后，这里会出现唯一 ASIN 主记录；「富化」后填充物理属性标签。" /></div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-ink-400 border-b border-cream-300">
                <th className="px-4 py-2 font-medium">ASIN</th>
                <th className="px-3 py-2 font-medium">品牌</th>
                <th className="px-3 py-2 font-medium">标题</th>
                <th className="px-3 py-2 font-medium">材质 / 风格</th>
                <th className="px-3 py-2 font-medium text-center">新品</th>
                <th className="px-3 py-2 font-medium text-center">月数</th>
                <th className="px-3 py-2 font-medium">状态</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => {
                const tags = r.tags ?? {};
                return (
                  <tr key={r.id} className="border-b border-cream-200 hover:bg-cream-50/60">
                    <td className="px-4 py-2 font-mono text-xs">
                      {r.detailUrl ? (
                        <a href={r.detailUrl} target="_blank" rel="noreferrer" className="text-claude-600 hover:underline">{r.asin}</a>
                      ) : r.asin}
                    </td>
                    <td className="px-3 py-2 text-ink-700">{r.brand ?? '—'}</td>
                    <td className="px-3 py-2 text-ink-600 max-w-[260px] truncate" title={r.title ?? ''}>{r.title ?? '—'}</td>
                    <td className="px-3 py-2 text-ink-600 text-xs">
                      {[tags.material, tags.style].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="px-3 py-2 text-center">{r.isNew == null ? '—' : r.isNew ? <span className="text-claude-600">新</span> : '老'}</td>
                    <td className="px-3 py-2 text-center text-ink-600">{r.monthsCount}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-flex items-center px-2 py-0.5 text-[11px] rounded-full ${TAG_STATUS_TONE[r.tagStatus] ?? 'bg-cream-200 text-ink-500'}`}>
                        {TAG_STATUS_LABEL[r.tagStatus] ?? r.tagStatus}
                      </span>
                      {r.needsReview && <span className="ml-1 text-[11px] text-amber-600">校验</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
