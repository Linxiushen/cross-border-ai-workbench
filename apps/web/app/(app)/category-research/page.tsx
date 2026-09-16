'use client';

/**
 * 品类调研 —— 项目列表 + 新建。
 * 公司内部市场调研 Agent：采集→合并→富化→分析 四阶段流水线的入口页。
 */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError, type CrProject } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { Button, Card, Field, Input, PageHeader, LoadingRow, EmptyState } from '@/components/ui/primitives';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  ingesting: '采集中',
  ingested: '已采集',
  merged: '已合并',
  enriching: '富化中',
  paused: '已暂停',
  analyzed: '已富化',
  done: '已完成',
  failed: '失败',
};
const STATUS_TONE: Record<string, string> = {
  draft: 'bg-cream-200 text-ink-600 border-cream-400',
  ingesting: 'bg-sky-50 text-sky-700 border-sky-200',
  ingested: 'bg-sky-50 text-sky-700 border-sky-200',
  merged: 'bg-violet-50 text-violet-700 border-violet-200',
  enriching: 'bg-amber-50 text-amber-700 border-amber-200',
  paused: 'bg-amber-50 text-amber-700 border-amber-200',
  analyzed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
};

function StatusChip({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[11px] rounded-full border font-medium ${STATUS_TONE[status] ?? STATUS_TONE.draft}`}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function fmtDate(s?: string | null): string {
  if (!s) return '—';
  try {
    return new Date(s).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    return '—';
  }
}

export default function CategoryResearchPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<CrProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState(false);

  // 新建表单
  const [name, setName] = useState('');
  const [category, setCategory] = useState('dresser');
  const [marketplace, setMarketplace] = useState('US');
  const [monthsBack, setMonthsBack] = useState(24);
  const [topN, setTopN] = useState(200);
  const [minRev, setMinRev] = useState(50000);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setProjects(await api.crListProjects());
    } catch (e: any) {
      toast.error(`加载失败: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const create = useCallback(async () => {
    if (!name.trim() || !category.trim()) {
      toast.error('请填写项目名称和品类');
      return;
    }
    setCreating(true);
    try {
      const p = await api.crCreateProject({
        name: name.trim(),
        category: category.trim(),
        marketplace: marketplace.trim() || 'US',
        monthsBack,
        topN,
        minMonthlyRevenue: minRev,
      });
      toast.success('项目已创建');
      setOpen(false);
      setName('');
      router.push(`/category-research/${p.id}`);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : String(e);
      toast.error(`创建失败: ${msg}`);
    } finally {
      setCreating(false);
    }
  }, [name, category, marketplace, monthsBack, topN, minRev, router]);

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8">
      <PageHeader
        eyebrow="Market Research"
        title="品类调研"
        subtitle="公司内部市场调研 Agent —— 采集 TOP ASIN、富化物理属性标签、确定性聚合出趋势 / 集中度 / 市占 / 竞品。"
        actions={<Button onClick={() => setOpen(true)}>新建调研</Button>}
      />

      {loading ? (
        <Card className="p-6"><LoadingRow label="加载项目…" /></Card>
      ) : projects.length === 0 ? (
        <Card className="p-2">
          <EmptyState
            icon="📊"
            title="还没有调研项目"
            hint="新建一个项目，灌入月度快照（或接入数据源），跑通合并 → 富化 → 分析，产出标签宽表与分析报告。"
            action={<Button onClick={() => setOpen(true)}>新建调研</Button>}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {projects.map((p) => (
            <Link key={p.id} href={`/category-research/${p.id}`} className="block">
              <Card interactive className="p-5 h-full">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <h3 className="font-serif text-lg text-ink-900 leading-tight line-clamp-2">{p.name}</h3>
                  <StatusChip status={p.status} />
                </div>
                <div className="flex flex-wrap gap-1.5 text-[11px] text-ink-500 mb-3">
                  <span className="px-1.5 py-0.5 rounded bg-cream-100 border border-cream-300">{p.category}</span>
                  <span className="px-1.5 py-0.5 rounded bg-cream-100 border border-cream-300">{p.marketplace}</span>
                  {p.config?.monthsBack ? (
                    <span className="px-1.5 py-0.5 rounded bg-cream-100 border border-cream-300">{p.config.monthsBack} 个月</span>
                  ) : null}
                  {p.config?.topN ? (
                    <span className="px-1.5 py-0.5 rounded bg-cream-100 border border-cream-300">TOP {p.config.topN}</span>
                  ) : null}
                </div>
                <div className="text-[11px] text-ink-400">创建于 {fmtDate(p.createdAt)}</div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <ResponsiveModal open={open} onClose={() => setOpen(false)} title="新建品类调研" maxWidthClass="max-w-lg">
        <ModalBody className="space-y-4">
          <Field label="项目名称" hint="例如：斗柜 US 2024-2026">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="斗柜 US 2024-2026" autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="品类 key" hint="内置 dresser（斗柜）；新增品类需配 schema">
              <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="dresser" />
            </Field>
            <Field label="站点">
              <Input value={marketplace} onChange={(e) => setMarketplace(e.target.value)} placeholder="US" />
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="回溯月数">
              <Input type="number" min={1} value={monthsBack} onChange={(e) => setMonthsBack(Number(e.target.value) || 24)} />
            </Field>
            <Field label="每月 TOP N">
              <Input type="number" min={1} value={topN} onChange={(e) => setTopN(Number(e.target.value) || 200)} />
            </Field>
            <Field label="月销售额下限($)">
              <Input type="number" min={0} value={minRev} onChange={(e) => setMinRev(Number(e.target.value) || 0)} />
            </Field>
          </div>
          <p className="text-[11px] text-ink-400">
            采集走预留数据源（卖家精灵 API/MCP，尚未接入）；未接入时进入详情页用「灌入快照」手动导入数据，即可跑通后续合并/富化/分析。
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={creating}>取消</Button>
          <Button onClick={create} loading={creating}>创建</Button>
        </ModalFooter>
      </ResponsiveModal>
    </div>
  );
}
