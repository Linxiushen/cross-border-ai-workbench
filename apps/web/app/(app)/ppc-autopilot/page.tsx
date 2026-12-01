'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';
import { Sheet, SheetBody } from '@/components/ui/sheet';
import { EmptyState as UiEmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { SkeletonCard, SkeletonText } from '@/components/ui/skeleton';
import { DataProvenanceBanner } from '@/components/ui/data-provenance-badge';
import { extractProvenance, type Provenance } from '@/lib/provenance';

/**
 * /ppc-autopilot — PPC 自动驾驶控制台
 *
 * 三块布局：
 *   1. 目标卡片 grid（当前 ACoS vs 目标 ACoS sparkline、状态、上次 tick）
 *   2. 决策审计流（pending 行有 approve / reject 按钮；high-risk 红边）
 *   3. Negatives drawer（按钮触发，弹出提案列表 + rationale）
 *
 * 风格对齐 settings/integrations：cream/ink/claude-orange、Suspense 包裹、toast。
 */

type Objective = 'acos' | 'tos' | 'sales';
type RiskTier = 'low' | 'med' | 'high';
type DecisionStatus = 'pending' | 'approved' | 'applied' | 'rejected';

type Goal = {
  id: string;
  campaignId: string;
  campaignName: string | null;
  objective: Objective;
  target: number;
  status: string;
  currentAcos: number | null;
  spendCents7d: number;
  salesCents7d: number;
  campaignState: string | null;
  gap: number | null;
  lastRunAt: string | null;
  guardrails: Record<string, any>;
};

type Decision = {
  id: string;
  goalId: string;
  action: 'bidUp' | 'bidDown' | 'pauseKeyword' | 'addNegative' | 'dayparting';
  riskTier: RiskTier;
  status: DecisionStatus;
  rationale: string;
  predictedImpact: Record<string, any>;
  deltaJson: Record<string, any>;
  createdAt: string;
  appliedAt: string | null;
};

type NegativeProposal = { term: string; classification: 'brand' | 'intent' | 'irrelevant'; rationale: string };

const API = '/api/v1/ppc/autopilot';

export default function PpcAutopilotPage() {
  return (
    <Suspense fallback={null}>
      <PpcAutopilotInner />
    </Suspense>
  );
}

type DecisionView = 'feed' | 'timeline';
type TimeRange = '24h' | '7d' | '30d' | 'all';
type ActionFilter = 'all' | Decision['action'];
type RiskFilter = 'all' | RiskTier;
type StatusFilter = 'all' | DecisionStatus;

function PpcAutopilotInner() {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  // Ad-sync mockCampaigns synthesizes impressions/clicks/spend (see audit Gap 3).
  // We surface a banner whenever the backend marks the page payload as such.
  const [provenance, setProvenance] = useState<Provenance | null>(null);
  const [loading, setLoading] = useState(true);
  const [decisionsLoading, setDecisionsLoading] = useState(true);
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [negatives, setNegatives] = useState<NegativeProposal[] | null>(null);
  const [harvestBusy, setHarvestBusy] = useState(false);
  const [tickingId, setTickingId] = useState<string | null>(null);
  const [actingDecisionId, setActingDecisionId] = useState<string | null>(null);

  // timeline view state
  const [view, setView] = useState<DecisionView>('feed');
  const [timeRange, setTimeRange] = useState<TimeRange>('7d');
  const [goalFilter, setGoalFilter] = useState<string>('all');
  const [actionFilter, setActionFilter] = useState<ActionFilter>('all');
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [groupByCampaign, setGroupByCampaign] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const [previewKind, setPreviewKind] = useState<'approve' | 'reject'>('approve');
  const [bulkBusy, setBulkBusy] = useState(false);

  // form state
  const [campaignId, setCampaignId] = useState('');
  const [objective, setObjective] = useState<Objective>('acos');
  const [target, setTarget] = useState(25);
  const [maxBidChangePct, setMaxBidChangePct] = useState(20);
  const [requireApproval, setRequireApproval] = useState(true);

  const authHeaders = useMemo(() => {
    const token = getToken();
    return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : null;
  }, []);

  const loadGoals = useCallback(async () => {
    if (!authHeaders) return;
    setLoading(true);
    try {
      const r = await fetch(`${API}/goals`, { headers: authHeaders });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = await r.json();
      // Support both raw-array (legacy) and envelope { data, provenance } (Stream B)
      const rows: Goal[] = Array.isArray(body) ? body : (body?.data ?? body?.rows ?? []);
      setGoals(rows);
      const p = extractProvenance(body);
      if (p) setProvenance(p);
    } catch (e: any) {
      toast.error(`目标加载失败: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  const loadDecisions = useCallback(async () => {
    if (!authHeaders) return;
    setDecisionsLoading(true);
    try {
      const r = await fetch(`${API}/decisions?limit=50`, { headers: authHeaders });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setDecisions(j.rows ?? []);
    } catch (e: any) {
      toast.error(`决策加载失败: ${e.message}`);
    } finally {
      setDecisionsLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => { loadGoals(); loadDecisions(); }, [loadGoals, loadDecisions]);

  const createGoal = async () => {
    if (!authHeaders) return toast.error('请先登录');
    if (!campaignId.trim()) return toast.error('请填写 campaignId');
    try {
      const r = await fetch(`${API}/goals`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          campaignId: campaignId.trim(),
          objective,
          target,
          guardrails: {
            maxBidChangePct: maxBidChangePct / 100,
            requireApprovalForRisky: requireApproval,
          },
        }),
      });
      if (!r.ok) throw new Error((await r.json())?.detail ?? `HTTP ${r.status}`);
      toast.success('目标已创建');
      setCreatingOpen(false);
      setCampaignId('');
      loadGoals();
    } catch (e: any) {
      toast.error(`创建失败: ${e.message}`);
    }
  };

  const tickGoal = async (id: string) => {
    if (!authHeaders) return;
    setTickingId(id);
    try {
      const r = await fetch(`${API}/goals/${id}/run`, { method: 'POST', headers: authHeaders });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      toast.success(`新增 ${j.decisionsCreated} 条决策（已应用 ${j.decisionsApplied}，待审批 ${j.decisionsPending}）`);
      loadGoals(); loadDecisions();
    } catch (e: any) {
      toast.error(`触发失败: ${e.message}`);
    } finally {
      setTickingId(null);
    }
  };

  const actDecision = async (id: string, kind: 'approve' | 'reject') => {
    if (!authHeaders) return;
    setActingDecisionId(id);
    try {
      const r = await fetch(`${API}/decisions/${id}/${kind}`, { method: 'POST', headers: authHeaders });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast.success(kind === 'approve' ? '已应用' : '已拒绝');
      loadDecisions();
    } catch (e: any) {
      toast.error(`${kind === 'approve' ? '审批' : '拒绝'}失败: ${e.message}`);
    } finally {
      setActingDecisionId(null);
    }
  };

  const harvest = async (cid: string) => {
    if (!authHeaders) return;
    setDrawerOpen(true);
    setHarvestBusy(true);
    setNegatives(null);
    try {
      const r = await fetch(`${API}/negatives/harvest`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ campaignId: cid, lookbackDays: 14 }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setNegatives(j.terms ?? []);
    } catch (e: any) {
      toast.error(`收割失败: ${e.message}`);
      setNegatives([]);
    } finally {
      setHarvestBusy(false);
    }
  };

  const pendingCount = decisions.filter((d) => d.status === 'pending').length;

  // ── timeline derived state ──
  const now = Date.now();
  const rangeMs =
    timeRange === '24h' ? 24 * 3600 * 1000
    : timeRange === '7d' ? 7 * 24 * 3600 * 1000
    : timeRange === '30d' ? 30 * 24 * 3600 * 1000
    : Number.POSITIVE_INFINITY;

  const filteredDecisions = useMemo(() => {
    return decisions.filter((d) => {
      const age = now - new Date(d.createdAt).getTime();
      if (age > rangeMs) return false;
      if (goalFilter !== 'all' && d.goalId !== goalFilter) return false;
      if (actionFilter !== 'all' && d.action !== actionFilter) return false;
      if (riskFilter !== 'all' && d.riskTier !== riskFilter) return false;
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      return true;
    });
  }, [decisions, rangeMs, now, goalFilter, actionFilter, riskFilter, statusFilter]);

  const goalById = useMemo(() => {
    const m = new Map<string, Goal>();
    goals.forEach((g) => m.set(g.id, g));
    return m;
  }, [goals]);

  // KPI: applied today
  const appliedToday = useMemo(() => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    return decisions.filter(
      (d) => d.status === 'applied' && d.appliedAt && new Date(d.appliedAt).getTime() >= startOfDay.getTime(),
    ).length;
  }, [decisions]);

  const pendingInRange = filteredDecisions.filter((d) => d.status === 'pending').length;
  const rejectedInRange = filteredDecisions.filter((d) => d.status === 'rejected').length;
  const highRiskPending = filteredDecisions.filter((d) => d.status === 'pending' && d.riskTier === 'high').length;

  const activeFilters: { key: string; label: string; clear: () => void }[] = [];
  if (goalFilter !== 'all') {
    const g = goalById.get(goalFilter);
    activeFilters.push({ key: 'goal', label: `目标: ${g?.campaignName ?? goalFilter.slice(0, 6)}`, clear: () => setGoalFilter('all') });
  }
  if (actionFilter !== 'all') activeFilters.push({ key: 'action', label: `动作: ${actionLabel(actionFilter as Decision['action'])}`, clear: () => setActionFilter('all') });
  if (riskFilter !== 'all') activeFilters.push({ key: 'risk', label: `风险: ${riskFilter}`, clear: () => setRiskFilter('all') });
  if (statusFilter !== 'all') activeFilters.push({ key: 'status', label: `状态: ${statusFilter}`, clear: () => setStatusFilter('all') });

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectableIds = filteredDecisions.filter((d) => d.status === 'pending').map((d) => d.id);
  const allInViewSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = () => {
    if (allInViewSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableIds));
    }
  };

  const openBulkPreview = (kind: 'approve' | 'reject') => {
    if (selectedIds.size === 0) return toast.error('请先勾选决策');
    setPreviewKind(kind);
    setPreviewIds(Array.from(selectedIds));
  };

  const confirmBulk = async () => {
    if (!previewIds || !authHeaders) return;
    setBulkBusy(true);
    let okCount = 0;
    let failCount = 0;
    for (const id of previewIds) {
      try {
        const r = await fetch(`${API}/decisions/${id}/${previewKind}`, { method: 'POST', headers: authHeaders });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        okCount++;
      } catch {
        failCount++;
      }
    }
    setBulkBusy(false);
    setPreviewIds(null);
    setSelectedIds(new Set());
    if (failCount === 0) toast.success(`${previewKind === 'approve' ? '已应用' : '已拒绝'} ${okCount} 条决策`);
    else toast.error(`完成 ${okCount} 条，失败 ${failCount} 条`);
    loadDecisions();
  };

  // group decisions by campaign for timeline
  const groupedByCampaign = useMemo(() => {
    if (!groupByCampaign) return null;
    const groups = new Map<string, Decision[]>();
    filteredDecisions.forEach((d) => {
      const g = goalById.get(d.goalId);
      const key = g?.campaignName ?? g?.campaignId.slice(0, 8) ?? d.goalId.slice(0, 8);
      const arr = groups.get(key) ?? [];
      arr.push(d);
      groups.set(key, arr);
    });
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [groupByCampaign, filteredDecisions, goalById]);

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-6xl mx-auto">
      {/* Header */}
      <div className="mb-8 flex flex-col md:flex-row md:items-start md:justify-between gap-4">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            PPC Autopilot
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">PPC 自动驾驶</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed">
            把"广告目标 + 护栏"翻译成出价决策，高风险变动走审批闸 · 自动收割否定词
          </p>
          {/* Provenance banner — auto-hides for real data */}
          <DataProvenanceBanner provenance={provenance} className="mt-4" />
        </div>
        <div className="flex items-center gap-3">
          {pendingCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-full border bg-amber-50 text-amber-700 border-amber-200 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              {pendingCount} 条待审批
            </span>
          )}
          <button
            onClick={() => setCreatingOpen(true)}
            className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
          >
            + 新建目标
          </button>
        </div>
      </div>

      {/* Goals grid */}
      <section className="mb-12">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">活跃目标</h2>
          <span className="text-[11px] text-ink-400">{goals.length} 个目标</span>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : goals.length === 0 ? (
          <EmptyState onCreate={() => setCreatingOpen(true)} />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
            {goals.map((g) => (
              <GoalCard
                key={g.id}
                goal={g}
                onTick={() => tickGoal(g.id)}
                onHarvest={() => harvest(g.campaignId)}
                ticking={tickingId === g.id}
              />
            ))}
          </div>
        )}
      </section>

      {/* KPI strip — visible whenever timeline is active */}
      {view === 'timeline' && (
        <section className="mb-6 grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-3">
          <KpiCard label="今日已应用" value={String(appliedToday)} tone="emerald" hint="status=applied · 今日" />
          <KpiCard label="待审批（视图内）" value={String(pendingInRange)} tone="amber" hint={`含 ${highRiskPending} 条高风险`} />
          <KpiCard label="已拒绝（视图内）" value={String(rejectedInRange)} tone="slate" hint={`时间范围 ${timeRange}`} />
          <KpiCard label="决策总数" value={String(filteredDecisions.length)} tone="claude" hint={activeFilters.length > 0 ? `${activeFilters.length} 项筛选中` : '无筛选'} />
        </section>
      )}

      {/* Decisions: feed | timeline */}
      <section className="mb-10">
        <div className="flex items-center justify-between mb-4 gap-4 flex-wrap">
          <div className="flex items-baseline gap-4">
            <h2 className="font-serif text-lg text-ink-900 tracking-tightish">决策审计流</h2>
            <div className="inline-flex rounded-lg border border-cream-400 bg-cream-50 p-0.5">
              {(['feed', 'timeline'] as DecisionView[]).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={[
                    'px-3 py-1 text-[11px] rounded-md font-medium transition-colors',
                    view === v ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700',
                  ].join(' ')}
                >
                  {v === 'feed' ? '时间流' : '泳道时间线'}
                </button>
              ))}
            </div>
          </div>
          <button
            onClick={loadDecisions}
            className="text-[11px] text-ink-500 hover:text-claude-orange"
          >
            刷新 ↻
          </button>
        </div>

        {view === 'timeline' && (
          <TimelineFilterBar
            timeRange={timeRange}
            onTimeRange={setTimeRange}
            goalFilter={goalFilter}
            onGoalFilter={setGoalFilter}
            goals={goals}
            actionFilter={actionFilter}
            onActionFilter={setActionFilter}
            riskFilter={riskFilter}
            onRiskFilter={setRiskFilter}
            statusFilter={statusFilter}
            onStatusFilter={setStatusFilter}
            groupByCampaign={groupByCampaign}
            onGroupByCampaign={setGroupByCampaign}
            activeFilters={activeFilters}
            onClearAll={() => {
              setGoalFilter('all');
              setActionFilter('all');
              setRiskFilter('all');
              setStatusFilter('all');
            }}
          />
        )}

        {decisionsLoading ? (
          <div className="bg-white border border-cream-400 rounded-2xl p-6">
            <SkeletonText lines={4} />
          </div>
        ) : decisions.length === 0 ? (
          <UiEmptyState
            variant="card"
            title="尚无决策记录"
            description="给一个目标点 “Tick now”,bid engine 会基于最近窗口的报表生成首批决策。"
          />
        ) : view === 'feed' ? (
          <div className="bg-white border border-cream-400 rounded-2xl divide-y divide-cream-200">
            {decisions.map((d) => (
              <DecisionRow
                key={d.id}
                decision={d}
                onApprove={() => actDecision(d.id, 'approve')}
                onReject={() => actDecision(d.id, 'reject')}
                acting={actingDecisionId === d.id}
              />
            ))}
          </div>
        ) : filteredDecisions.length === 0 ? (
          <div className="bg-cream-50 border border-cream-400 rounded-2xl p-10 text-center">
            <div className="text-ink-500 text-sm">所选筛选条件下没有决策 — 试着扩大时间范围或清除筛选</div>
          </div>
        ) : groupedByCampaign ? (
          <div className="space-y-5">
            {groupedByCampaign.map(([campaign, items]) => (
              <div key={campaign}>
                <div className="flex items-baseline justify-between mb-2 px-1">
                  <div className="text-[11px] uppercase tracking-eyebrow font-medium text-ink-500">
                    {campaign}
                  </div>
                  <div className="text-[10px] text-ink-400">{items.length} 条</div>
                </div>
                <TimelineSwimlanes
                  decisions={items}
                  selectedIds={selectedIds}
                  onToggle={toggleSelected}
                  expandedId={expandedId}
                  onExpand={setExpandedId}
                  goalById={goalById}
                  onApprove={(id) => actDecision(id, 'approve')}
                  onReject={(id) => actDecision(id, 'reject')}
                  acting={actingDecisionId}
                />
              </div>
            ))}
          </div>
        ) : (
          <>
            <SwimlaneSelectAllBar
              total={selectableIds.length}
              checked={allInViewSelected}
              onToggle={toggleSelectAll}
            />
            <TimelineSwimlanes
              decisions={filteredDecisions}
              selectedIds={selectedIds}
              onToggle={toggleSelected}
              expandedId={expandedId}
              onExpand={setExpandedId}
              goalById={goalById}
              onApprove={(id) => actDecision(id, 'approve')}
              onReject={(id) => actDecision(id, 'reject')}
              acting={actingDecisionId}
            />
          </>
        )}
      </section>

      {/* Bulk action bar */}
      {view === 'timeline' && selectedIds.size > 0 && (
        <div className="fixed bottom-4 sm:bottom-6 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-40 bg-ink-900 text-cream-50 rounded-2xl shadow-lift px-4 sm:px-5 py-3 flex items-center gap-3 sm:gap-4 flex-wrap justify-center">
          <span className="text-sm">已选 <b className="font-mono">{selectedIds.size}</b> 条决策</span>
          <span className="w-px h-5 bg-cream-50/30" />
          <button
            onClick={() => openBulkPreview('approve')}
            className="px-3 py-1.5 text-xs rounded-md bg-emerald-500 hover:bg-emerald-400 text-white font-medium"
          >
            批量审批 (Dry-run)
          </button>
          <button
            onClick={() => openBulkPreview('reject')}
            className="px-3 py-1.5 text-xs rounded-md bg-rose-500 hover:bg-rose-400 text-white font-medium"
          >
            批量拒绝
          </button>
          <button
            onClick={() => setSelectedIds(new Set())}
            className="text-xs text-cream-50/70 hover:text-cream-50 underline underline-offset-2"
          >
            清空
          </button>
        </div>
      )}

      {/* Dry-run preview modal */}
      {previewIds && (
        <Modal
          title={previewKind === 'approve' ? '预览：批量审批' : '预览：批量拒绝'}
          onClose={() => !bulkBusy && setPreviewIds(null)}
        >
          <DryRunPreview
            decisions={decisions.filter((d) => previewIds.includes(d.id))}
            goalById={goalById}
            kind={previewKind}
          />
          <div className="flex justify-end gap-2 pt-4 mt-4 border-t border-cream-200">
            <button
              onClick={() => setPreviewIds(null)}
              disabled={bulkBusy}
              className="px-3 py-1.5 text-sm rounded-lg bg-cream-100 hover:bg-cream-200 text-ink-700 border border-cream-400 disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={confirmBulk}
              disabled={bulkBusy}
              className={[
                'px-4 py-1.5 text-sm rounded-lg font-medium text-cream-50 disabled:opacity-50',
                previewKind === 'approve' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-rose-600 hover:bg-rose-500',
              ].join(' ')}
            >
              {bulkBusy ? '处理中…' : `确认${previewKind === 'approve' ? '应用' : '拒绝'} ${previewIds.length} 条`}
            </button>
          </div>
        </Modal>
      )}

      {/* Create-goal modal */}
      {creatingOpen && (
        <Modal title="新建 PPC 目标" onClose={() => setCreatingOpen(false)}>
          <div className="space-y-4">
            <Field label="Amazon Ad Campaign ID">
              <input
                value={campaignId}
                onChange={(e) => setCampaignId(e.target.value)}
                placeholder="UUID of AmazonAdCampaign"
                className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm font-mono text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
              />
            </Field>
            <Field label="目标类型">
              <div className="flex gap-2">
                {(['acos', 'tos', 'sales'] as Objective[]).map((o) => (
                  <button
                    key={o}
                    onClick={() => setObjective(o)}
                    className={[
                      'px-3 py-1.5 text-xs rounded-full border font-medium',
                      objective === o
                        ? 'bg-ink-900 text-cream-50 border-ink-900'
                        : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400',
                    ].join(' ')}
                  >
                    {o === 'acos' ? 'ACoS %' : o === 'tos' ? 'TOS 排名' : 'Sales $'}
                  </button>
                ))}
              </div>
            </Field>
            <Field label={`目标值（${objective === 'acos' ? '%' : objective === 'tos' ? '名次' : '$'}）`}>
              <input
                type="number"
                value={target}
                onChange={(e) => setTarget(+e.target.value)}
                className="w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-sm focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
              />
            </Field>
            <Field label={`单次出价变动上限：${maxBidChangePct}%`}>
              <input
                type="range" min={5} max={50} step={5}
                value={maxBidChangePct}
                onChange={(e) => setMaxBidChangePct(+e.target.value)}
                className="w-full accent-claude-orange"
              />
            </Field>
            <label className="flex items-center gap-2 text-sm text-ink-700">
              <input
                type="checkbox"
                checked={requireApproval}
                onChange={(e) => setRequireApproval(e.target.checked)}
                className="accent-claude-orange"
              />
              高风险决策须人工审批（推荐）
            </label>
            <div className="flex justify-end gap-2 pt-2 border-t border-cream-200">
              <button
                onClick={() => setCreatingOpen(false)}
                className="px-3 py-1.5 text-sm rounded-lg bg-cream-100 hover:bg-cream-200 text-ink-700 border border-cream-400"
              >
                取消
              </button>
              <button
                onClick={createGoal}
                className="px-4 py-1.5 text-sm rounded-lg bg-ink-900 hover:bg-ink-800 text-cream-50 font-medium"
              >
                创建
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Negatives drawer */}
      {drawerOpen && (
        <Drawer title="否定词收割提案" onClose={() => setDrawerOpen(false)}>
          {harvestBusy ? (
            <div className="py-12 text-center text-ink-400 text-sm">LLM 正在分析搜索词...</div>
          ) : !negatives || negatives.length === 0 ? (
            <div className="py-12 text-center text-ink-500 text-sm">
              暂无可分析的搜索词 — 等 search-term 报表回流后再试
            </div>
          ) : (
            <div className="space-y-2">
              {negatives.map((n, i) => (
                <div
                  key={i}
                  className={[
                    'p-3 rounded-lg border text-sm',
                    n.classification === 'irrelevant'
                      ? 'bg-rose-50 border-rose-200'
                      : n.classification === 'brand'
                      ? 'bg-claude-50 border-claude-200'
                      : 'bg-cream-50 border-cream-300',
                  ].join(' ')}
                >
                  <div className="flex items-start justify-between gap-3 mb-1">
                    <span className="font-mono text-ink-900">{n.term}</span>
                    <span className={[
                      'text-[10px] px-1.5 py-0.5 rounded-full font-medium uppercase tracking-wider',
                      n.classification === 'irrelevant' ? 'bg-rose-100 text-rose-700' :
                      n.classification === 'brand' ? 'bg-claude-100 text-claude-700' :
                      'bg-ink-100 text-ink-600',
                    ].join(' ')}>{n.classification}</span>
                  </div>
                  <div className="text-xs text-ink-500 leading-relaxed">{n.rationale}</div>
                </div>
              ))}
            </div>
          )}
        </Drawer>
      )}
    </main>
  );
}

/* ───────────── sub-components ───────────── */

function GoalCard({
  goal, onTick, onHarvest, ticking,
}: { goal: Goal; onTick: () => void; onHarvest: () => void; ticking: boolean }) {
  const sparkBars = useMemo(() => Array.from({ length: 12 }).map((_, i) => {
    // 视觉占位：以 current vs target 派生一条假趋势
    const base = goal.currentAcos ?? goal.target;
    const noise = Math.sin(i * 0.7 + goal.id.length) * 4;
    return Math.max(2, base + noise);
  }), [goal.currentAcos, goal.target, goal.id]);

  const status = goal.gap == null ? 'unknown' : goal.gap > 5 ? 'over' : goal.gap < -5 ? 'under' : 'on-target';
  const statusTone =
    status === 'over' ? 'bg-rose-50 text-rose-700 border-rose-200'
    : status === 'under' ? 'bg-claude-50 text-claude-700 border-claude-200'
    : status === 'on-target' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : 'bg-cream-100 text-ink-500 border-cream-300';
  const statusLabel =
    status === 'over' ? '超标' : status === 'under' ? '低于目标' : status === 'on-target' ? '达标' : '无指标';

  return (
    <div className="group bg-white border border-cream-400 rounded-2xl p-5 transition-all duration-200 hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 relative overflow-hidden flex flex-col">
      <div className="flex items-start justify-between mb-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-serif text-base text-ink-900 truncate" title={goal.campaignName ?? goal.campaignId}>
            {goal.campaignName ?? goal.campaignId.slice(0, 8) + '…'}
          </h3>
          <div className="text-[11px] text-ink-400 mt-0.5">{goal.objective.toUpperCase()} · {goal.target}{goal.objective === 'acos' ? '%' : ''}</div>
        </div>
        <span className={`shrink-0 inline-flex items-center px-2 py-0.5 text-[11px] rounded-full border font-medium ${statusTone}`}>
          {statusLabel}
        </span>
      </div>

      {/* sparkline */}
      <div className="h-12 flex items-end gap-0.5 mb-3" aria-hidden>
        {sparkBars.map((v, i) => (
          <div
            key={i}
            className="flex-1 rounded-sm bg-claude-orange/30 group-hover:bg-claude-orange/60 transition-colors"
            style={{ height: `${Math.min(100, (v / Math.max(goal.target, 1)) * 60)}%` }}
          />
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs mb-4">
        <Metric label="当前 ACoS" value={goal.currentAcos != null ? `${goal.currentAcos.toFixed(1)}%` : '—'} />
        <Metric label="目标" value={`${goal.target}${goal.objective === 'acos' ? '%' : ''}`} />
        <Metric label="近 7 天花费" value={`$${(goal.spendCents7d / 100).toFixed(0)}`} />
        <Metric label="近 7 天销售" value={`$${(goal.salesCents7d / 100).toFixed(0)}`} />
      </div>

      <div className="mt-auto flex items-center justify-between gap-2 pt-3 border-t border-cream-200">
        <span className="text-[10px] text-ink-400">
          {goal.lastRunAt ? `上次 tick: ${new Date(goal.lastRunAt).toLocaleString('zh-CN', { hour12: false })}` : '尚未运行'}
        </span>
        <div className="flex gap-2">
          <button
            onClick={onHarvest}
            className="text-[11px] text-ink-600 hover:text-claude-orange underline underline-offset-2"
          >
            否定词
          </button>
          <button
            onClick={onTick}
            disabled={ticking}
            className="inline-flex items-center px-3 py-1 bg-ink-900 hover:bg-ink-800 disabled:opacity-50 disabled:cursor-not-allowed text-cream-50 text-[11px] rounded-md font-medium"
          >
            {ticking ? '处理中…' : 'Tick now →'}
          </button>
        </div>
      </div>

      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] text-ink-400 uppercase tracking-wider">{label}</div>
      <div className="text-ink-900 font-medium">{value}</div>
    </div>
  );
}

function DecisionRow({
  decision, onApprove, onReject, acting,
}: { decision: Decision; onApprove: () => void; onReject: () => void; acting: boolean }) {
  const riskColors: Record<RiskTier, string> = {
    low: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    med: 'bg-amber-50 text-amber-700 border-amber-200',
    high: 'bg-rose-50 text-rose-700 border-rose-200',
  };
  const statusColors: Record<DecisionStatus, string> = {
    pending: 'bg-amber-50 text-amber-700',
    approved: 'bg-claude-50 text-claude-700',
    applied: 'bg-emerald-50 text-emerald-700',
    rejected: 'bg-cream-100 text-ink-500',
  };
  return (
    <div className={[
      'px-5 py-4 flex items-start gap-4 transition-colors hover:bg-cream-50',
      decision.riskTier === 'high' && decision.status === 'pending' ? 'border-l-2 border-l-rose-400' : '',
    ].join(' ')}>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <span className="text-sm text-ink-900 font-medium">{actionLabel(decision.action)}</span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded-full border font-medium uppercase tracking-wider ${riskColors[decision.riskTier]}`}>
            {decision.riskTier}
          </span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${statusColors[decision.status]}`}>
            {decision.status}
          </span>
          <span className="text-[10px] text-ink-400 ml-auto">
            {new Date(decision.createdAt).toLocaleString('zh-CN', { hour12: false })}
          </span>
        </div>
        <p className="text-xs text-ink-600 leading-relaxed mb-1">{decision.rationale}</p>
        {decision.predictedImpact && Object.keys(decision.predictedImpact).length > 0 && (
          <div className="text-[10px] text-ink-400 font-mono">
            {Object.entries(decision.predictedImpact)
              .map(([k, v]) => `${k}=${typeof v === 'number' ? v.toFixed(2) : v}`)
              .join(' · ')}
          </div>
        )}
      </div>
      {decision.status === 'pending' && (
        <div className="flex gap-2 shrink-0">
          <button
            onClick={onReject}
            disabled={acting}
            className="px-3 py-1 text-xs rounded-md border border-cream-400 bg-white hover:bg-cream-100 text-ink-600 disabled:opacity-50"
          >
            拒绝
          </button>
          <button
            onClick={onApprove}
            disabled={acting}
            className="px-3 py-1 text-xs rounded-md bg-ink-900 hover:bg-ink-800 text-cream-50 font-medium disabled:opacity-50"
          >
            审批
          </button>
        </div>
      )}
    </div>
  );
}

function actionLabel(a: Decision['action']): string {
  return ({
    bidUp: '加价',
    bidDown: '降价',
    pauseKeyword: '暂停关键词',
    addNegative: '添加否定词',
    dayparting: '分时段竞价',
  } as Record<Decision['action'], string>)[a];
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <UiEmptyState
      variant="card"
      icon={<EmptyInbox />}
      title="还没有 PPC 目标"
      description="把 ACoS / TOS / Sales 目标交给自动驾驶 —— LLM + bid engine + 审批闸,每一步都留痕。"
      action={{ label: '创建第一个目标', onClick: onCreate }}
    />
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-eyebrow font-medium text-ink-500 mb-1.5">{label}</div>
      {children}
    </div>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <ResponsiveModal open onClose={onClose} title={title} maxWidthClass="max-w-md">
      <ModalBody>{children}</ModalBody>
    </ResponsiveModal>
  );
}

function Drawer({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} side="right" title={title} widthClass="w-full sm:w-[480px]" fullScreenOnMobile>
      <SheetBody>{children}</SheetBody>
    </Sheet>
  );
}

/* ───────────── KPI Card ───────────── */

function KpiCard({
  label, value, tone, hint,
}: { label: string; value: string; tone: 'emerald' | 'amber' | 'slate' | 'claude'; hint?: string }) {
  const toneMap: Record<typeof tone, string> = {
    emerald: 'border-emerald-200 bg-emerald-50',
    amber: 'border-amber-200 bg-amber-50',
    slate: 'border-cream-300 bg-cream-50',
    claude: 'border-claude-200 bg-claude-50',
  };
  const dotMap: Record<typeof tone, string> = {
    emerald: 'bg-emerald-500',
    amber: 'bg-amber-500',
    slate: 'bg-ink-400',
    claude: 'bg-claude-orange',
  };
  return (
    <div className={`rounded-2xl border p-4 ${toneMap[tone]}`}>
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-eyebrow font-medium text-ink-600">
        <span className={`w-1.5 h-1.5 rounded-full ${dotMap[tone]}`} />
        {label}
      </div>
      <div className="font-serif text-2xl text-ink-900 mt-1">{value}</div>
      {hint && <div className="text-[10px] text-ink-500 mt-1">{hint}</div>}
    </div>
  );
}

/* ───────────── Timeline Filter Bar ───────────── */

function TimelineFilterBar({
  timeRange, onTimeRange,
  goalFilter, onGoalFilter, goals,
  actionFilter, onActionFilter,
  riskFilter, onRiskFilter,
  statusFilter, onStatusFilter,
  groupByCampaign, onGroupByCampaign,
  activeFilters, onClearAll,
}: {
  timeRange: TimeRange;
  onTimeRange: (t: TimeRange) => void;
  goalFilter: string;
  onGoalFilter: (id: string) => void;
  goals: Goal[];
  actionFilter: ActionFilter;
  onActionFilter: (a: ActionFilter) => void;
  riskFilter: RiskFilter;
  onRiskFilter: (r: RiskFilter) => void;
  statusFilter: StatusFilter;
  onStatusFilter: (s: StatusFilter) => void;
  groupByCampaign: boolean;
  onGroupByCampaign: (v: boolean) => void;
  activeFilters: { key: string; label: string; clear: () => void }[];
  onClearAll: () => void;
}) {
  const selectCls = 'text-xs px-2.5 py-1 bg-white border border-cream-400 rounded-md focus:outline-none focus:border-claude-400 focus:shadow-ringClaude text-ink-800';

  return (
    <div className="mb-4 bg-cream-50 border border-cream-300 rounded-xl px-4 py-3 sticky top-0 z-10 backdrop-blur-sm">
      <div className="flex flex-wrap items-center gap-2">
        {/* Time range pills */}
        <div className="inline-flex rounded-md border border-cream-400 bg-white p-0.5">
          {(['24h', '7d', '30d', 'all'] as TimeRange[]).map((t) => (
            <button
              key={t}
              onClick={() => onTimeRange(t)}
              className={[
                'px-2.5 py-1 text-[11px] rounded-[5px] font-medium transition-colors',
                timeRange === t ? 'bg-ink-900 text-cream-50' : 'text-ink-600 hover:text-ink-900',
              ].join(' ')}
            >
              {t === 'all' ? '全部' : t}
            </button>
          ))}
        </div>

        <span className="w-px h-5 bg-cream-300" />

        <select value={goalFilter} onChange={(e) => onGoalFilter(e.target.value)} className={selectCls}>
          <option value="all">全部目标</option>
          {goals.map((g) => (
            <option key={g.id} value={g.id}>{g.campaignName ?? g.campaignId.slice(0, 8)}</option>
          ))}
        </select>

        <select value={actionFilter} onChange={(e) => onActionFilter(e.target.value as ActionFilter)} className={selectCls}>
          <option value="all">全部动作</option>
          <option value="bidUp">加价</option>
          <option value="bidDown">降价</option>
          <option value="pauseKeyword">暂停关键词</option>
          <option value="addNegative">添加否定词</option>
          <option value="dayparting">分时段竞价</option>
        </select>

        <select value={riskFilter} onChange={(e) => onRiskFilter(e.target.value as RiskFilter)} className={selectCls}>
          <option value="all">全部风险</option>
          <option value="low">low</option>
          <option value="med">med</option>
          <option value="high">high</option>
        </select>

        <select value={statusFilter} onChange={(e) => onStatusFilter(e.target.value as StatusFilter)} className={selectCls}>
          <option value="all">全部状态</option>
          <option value="pending">pending</option>
          <option value="approved">approved</option>
          <option value="applied">applied</option>
          <option value="rejected">rejected</option>
        </select>

        <label className="ml-auto flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer">
          <input
            type="checkbox"
            checked={groupByCampaign}
            onChange={(e) => onGroupByCampaign(e.target.checked)}
            className="accent-claude-orange"
          />
          按 Campaign 分组
        </label>
      </div>

      {activeFilters.length > 0 && (
        <div className="mt-2 pt-2 border-t border-cream-300 flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mr-1">激活筛选</span>
          {activeFilters.map((f) => (
            <button
              key={f.key}
              onClick={f.clear}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] bg-white border border-cream-400 rounded-full text-ink-700 hover:border-rose-300 hover:text-rose-600"
            >
              {f.label}
              <span className="text-ink-400 group-hover:text-rose-500">×</span>
            </button>
          ))}
          <button
            onClick={onClearAll}
            className="text-[10px] text-ink-500 hover:text-claude-orange ml-1 underline underline-offset-2"
          >
            全部清除
          </button>
        </div>
      )}
    </div>
  );
}

/* ───────────── Select-all bar ───────────── */

function SwimlaneSelectAllBar({
  total, checked, onToggle,
}: { total: number; checked: boolean; onToggle: () => void }) {
  if (total === 0) return null;
  return (
    <div className="mb-2 px-3 py-1.5 bg-white border border-cream-300 rounded-lg flex items-center gap-2 text-[11px] text-ink-600">
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="accent-claude-orange"
      />
      全选 {total} 条待审批决策
    </div>
  );
}

/* ───────────── Timeline Swimlanes ───────────── */

const LANE_DEFS: { status: DecisionStatus; label: string; head: string; row: string; dot: string }[] = [
  { status: 'pending',  label: '待审批 Pending',  head: 'bg-amber-50 border-amber-200 text-amber-700',     row: 'border-amber-200 bg-amber-50/30',  dot: 'bg-amber-500' },
  { status: 'approved', label: '已批准 Approved', head: 'bg-claude-50 border-claude-200 text-claude-700', row: 'border-claude-200 bg-claude-50/30', dot: 'bg-claude-orange' },
  { status: 'applied',  label: '已应用 Applied',  head: 'bg-emerald-50 border-emerald-200 text-emerald-700', row: 'border-emerald-200 bg-emerald-50/30', dot: 'bg-emerald-500' },
  { status: 'rejected', label: '已拒绝 Rejected', head: 'bg-cream-100 border-cream-300 text-ink-500',     row: 'border-cream-300 bg-cream-50/40',  dot: 'bg-ink-400' },
];

function TimelineSwimlanes({
  decisions, selectedIds, onToggle, expandedId, onExpand, goalById, onApprove, onReject, acting,
}: {
  decisions: Decision[];
  selectedIds: Set<string>;
  onToggle: (id: string) => void;
  expandedId: string | null;
  onExpand: (id: string | null) => void;
  goalById: Map<string, Goal>;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  acting: string | null;
}) {
  // sort by createdAt desc within each lane
  const byLane = useMemo(() => {
    const m = new Map<DecisionStatus, Decision[]>();
    LANE_DEFS.forEach((l) => m.set(l.status, []));
    decisions.forEach((d) => {
      const arr = m.get(d.status) ?? [];
      arr.push(d);
      m.set(d.status, arr);
    });
    m.forEach((arr) => arr.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
    return m;
  }, [decisions]);

  return (
    <div className="space-y-3">
      {LANE_DEFS.map((lane) => {
        const items = byLane.get(lane.status) ?? [];
        return (
          <div key={lane.status} className={`rounded-2xl border ${lane.head.split(' ').filter((c) => c.startsWith('border-')).join(' ')} bg-white overflow-hidden`}>
            <div className={`flex items-center justify-between px-4 py-2 border-b ${lane.head}`}>
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${lane.dot}`} />
                <span className="text-[11px] font-medium uppercase tracking-eyebrow">{lane.label}</span>
              </div>
              <span className="text-[10px] font-mono opacity-70">{items.length}</span>
            </div>
            {items.length === 0 ? (
              <div className="px-4 py-3 text-[11px] text-ink-400 italic">— 此泳道暂无决策 —</div>
            ) : (
              <div className="divide-y divide-cream-200">
                {items.map((d) => (
                  <TimelineRow
                    key={d.id}
                    decision={d}
                    selected={selectedIds.has(d.id)}
                    onToggle={() => onToggle(d.id)}
                    expanded={expandedId === d.id}
                    onExpand={() => onExpand(expandedId === d.id ? null : d.id)}
                    goal={goalById.get(d.goalId)}
                    onApprove={() => onApprove(d.id)}
                    onReject={() => onReject(d.id)}
                    acting={acting === d.id}
                    laneRowCls={lane.row}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ───────────── Timeline Row (inline expand + sparkline + checkbox) ───────────── */

function TimelineRow({
  decision, selected, onToggle, expanded, onExpand, goal, onApprove, onReject, acting, laneRowCls,
}: {
  decision: Decision;
  selected: boolean;
  onToggle: () => void;
  expanded: boolean;
  onExpand: () => void;
  goal: Goal | undefined;
  onApprove: () => void;
  onReject: () => void;
  acting: boolean;
  laneRowCls: string;
}) {
  const riskColors: Record<RiskTier, string> = {
    low: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    med: 'bg-amber-50 text-amber-700 border-amber-200',
    high: 'bg-rose-50 text-rose-700 border-rose-200',
  };
  const isPending = decision.status === 'pending';
  const campaign = goal?.campaignName ?? goal?.campaignId.slice(0, 8) ?? '—';

  // tiny predicted-impact sparkline
  const sparks = useMemo(() => {
    const seed = decision.id.length + decision.action.length;
    return Array.from({ length: 10 }).map((_, i) => 30 + Math.sin(i * 0.9 + seed) * 20 + (decision.action === 'bidDown' ? -i : i));
  }, [decision.id, decision.action]);

  return (
    <div className={`${laneRowCls} px-4 py-3`}>
      <div className="flex items-start gap-3">
        {isPending ? (
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            className="mt-1 accent-claude-orange shrink-0"
            aria-label="选择此决策"
          />
        ) : (
          <span className="w-4 shrink-0" />
        )}

        <button
          onClick={onExpand}
          className="flex-1 min-w-0 text-left"
        >
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="text-sm text-ink-900 font-medium">{actionLabel(decision.action)}</span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full border font-medium uppercase tracking-wider ${riskColors[decision.riskTier]}`}>
              {decision.riskTier}
            </span>
            <span className="text-[10px] text-ink-500 font-mono truncate">· {campaign}</span>
            <span className="text-[10px] text-ink-400 ml-auto shrink-0">
              {new Date(decision.createdAt).toLocaleString('zh-CN', { hour12: false })}
            </span>
            <span className={`text-[10px] text-ink-400 transition-transform ${expanded ? 'rotate-90' : ''}`}>▸</span>
          </div>
          <div className="flex items-center gap-3">
            <p className="text-xs text-ink-600 leading-relaxed flex-1 line-clamp-1">{decision.rationale}</p>
            <Sparkline values={sparks} accent={decision.action === 'bidUp' ? 'emerald' : decision.action === 'bidDown' ? 'rose' : 'claude'} />
          </div>
        </button>

        {isPending && (
          <div className="flex gap-1.5 shrink-0">
            <button
              onClick={onReject}
              disabled={acting}
              className="px-2.5 py-1 text-[11px] rounded-md border border-cream-400 bg-white hover:bg-cream-100 text-ink-600 disabled:opacity-50"
            >
              拒绝
            </button>
            <button
              onClick={onApprove}
              disabled={acting}
              className="px-2.5 py-1 text-[11px] rounded-md bg-ink-900 hover:bg-ink-800 text-cream-50 font-medium disabled:opacity-50"
            >
              审批
            </button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="mt-3 ml-7 rounded-lg border border-cream-300 bg-white p-3 space-y-2">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <KV k="Goal" v={campaign} />
            <KV k="Action" v={decision.action} mono />
            <KV k="Risk" v={decision.riskTier} mono />
            <KV k="Status" v={decision.status} mono />
            <KV k="Created" v={new Date(decision.createdAt).toLocaleString('zh-CN', { hour12: false })} />
            <KV k="Applied" v={decision.appliedAt ? new Date(decision.appliedAt).toLocaleString('zh-CN', { hour12: false }) : '—'} />
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">Rationale (自动驾驶推理)</div>
            <p className="text-xs text-ink-700 leading-relaxed bg-cream-50 rounded px-2 py-1.5 border border-cream-200">{decision.rationale}</p>
          </div>
          {decision.deltaJson && Object.keys(decision.deltaJson).length > 0 && (
            <div>
              <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">Delta</div>
              <pre className="text-[11px] text-ink-700 bg-cream-50 rounded px-2 py-1.5 border border-cream-200 overflow-x-auto font-mono">
{JSON.stringify(decision.deltaJson, null, 2)}
              </pre>
            </div>
          )}
          {decision.predictedImpact && Object.keys(decision.predictedImpact).length > 0 && (
            <div>
              <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">预测影响 (7d)</div>
              <div className="flex flex-wrap gap-3 text-[11px] font-mono text-ink-700">
                {Object.entries(decision.predictedImpact).map(([k, v]) => (
                  <span key={k} className="bg-claude-50 border border-claude-200 rounded px-1.5 py-0.5">
                    {k}=<b>{typeof v === 'number' ? v.toFixed(2) : String(v)}</b>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function KV({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div>
      <div className="text-[10px] text-ink-400 uppercase tracking-wider">{k}</div>
      <div className={`text-ink-800 ${mono ? 'font-mono text-[11px]' : ''}`}>{v}</div>
    </div>
  );
}

function Sparkline({ values, accent }: { values: number[]; accent: 'emerald' | 'rose' | 'claude' }) {
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const fill =
    accent === 'emerald' ? 'bg-emerald-400/70'
    : accent === 'rose' ? 'bg-rose-400/70'
    : 'bg-claude-orange/70';
  return (
    <div className="h-6 w-20 flex items-end gap-[1px] shrink-0" aria-hidden>
      {values.map((v, i) => (
        <div
          key={i}
          className={`flex-1 rounded-sm ${fill}`}
          style={{ height: `${Math.max(8, ((v - min) / range) * 100)}%` }}
        />
      ))}
    </div>
  );
}

/* ───────────── Dry-run Preview ───────────── */

function DryRunPreview({
  decisions, goalById, kind,
}: { decisions: Decision[]; goalById: Map<string, Goal>; kind: 'approve' | 'reject' }) {
  // aggregate predicted impact
  const totals = useMemo(() => {
    let spendDelta = 0;
    let salesDelta = 0;
    let acosSum = 0;
    let acosCount = 0;
    decisions.forEach((d) => {
      const p = d.predictedImpact ?? {};
      if (typeof p.spendDeltaCents === 'number') spendDelta += p.spendDeltaCents;
      if (typeof p.salesDeltaCents === 'number') salesDelta += p.salesDeltaCents;
      if (typeof p.acosDeltaPct === 'number') { acosSum += p.acosDeltaPct; acosCount++; }
    });
    return {
      spendDelta,
      salesDelta,
      avgAcosDelta: acosCount > 0 ? acosSum / acosCount : null,
    };
  }, [decisions]);

  const high = decisions.filter((d) => d.riskTier === 'high').length;

  return (
    <div className="space-y-3">
      <div className="text-xs text-ink-600 leading-relaxed">
        {kind === 'approve'
          ? '以下变动将一次性写入 Amazon Ads API。请确认聚合影响在可接受范围内：'
          : '以下决策将被拒绝并归档，不会发起任何 Amazon Ads API 调用：'}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <PreviewStat label="预计 7d 花费 Δ" value={`${totals.spendDelta >= 0 ? '+' : ''}$${(totals.spendDelta / 100).toFixed(0)}`} tone={totals.spendDelta > 0 ? 'rose' : 'emerald'} />
        <PreviewStat label="预计 7d 销售 Δ" value={`${totals.salesDelta >= 0 ? '+' : ''}$${(totals.salesDelta / 100).toFixed(0)}`} tone={totals.salesDelta >= 0 ? 'emerald' : 'rose'} />
        <PreviewStat label="平均 ACoS Δ" value={totals.avgAcosDelta == null ? '—' : `${totals.avgAcosDelta >= 0 ? '+' : ''}${totals.avgAcosDelta.toFixed(1)}%`} tone={(totals.avgAcosDelta ?? 0) <= 0 ? 'emerald' : 'rose'} />
      </div>

      {high > 0 && kind === 'approve' && (
        <div className="text-[11px] px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700">
          ⚠️ 此批次包含 <b>{high}</b> 条 high-risk 决策 — 一旦确认无法回滚。
        </div>
      )}

      <div className="max-h-64 overflow-y-auto border border-cream-300 rounded-lg divide-y divide-cream-200">
        {decisions.map((d) => {
          const g = goalById.get(d.goalId);
          return (
            <div key={d.id} className="px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <span className="font-medium text-ink-800">{actionLabel(d.action)}</span>
                <span className="text-[10px] text-ink-500 font-mono">{g?.campaignName ?? g?.campaignId.slice(0, 8) ?? '—'}</span>
              </div>
              {d.deltaJson?.fromBidCents != null && d.deltaJson?.toBidCents != null && (
                <div className="text-[11px] text-ink-600 font-mono">
                  bid: ${(d.deltaJson.fromBidCents / 100).toFixed(2)} → <b>${(d.deltaJson.toBidCents / 100).toFixed(2)}</b>
                </div>
              )}
              {d.deltaJson?.fromBudgetCents != null && d.deltaJson?.toBudgetCents != null && (
                <div className="text-[11px] text-ink-600 font-mono">
                  budget: ${(d.deltaJson.fromBudgetCents / 100).toFixed(0)} → <b>${(d.deltaJson.toBudgetCents / 100).toFixed(0)}</b>
                </div>
              )}
              <p className="text-[11px] text-ink-500 leading-snug mt-0.5 line-clamp-1">{d.rationale}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PreviewStat({ label, value, tone }: { label: string; value: string; tone: 'emerald' | 'rose' }) {
  const cls = tone === 'emerald' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700';
  return (
    <div className={`rounded-lg border p-2 ${cls}`}>
      <div className="text-[10px] uppercase tracking-eyebrow font-medium opacity-70">{label}</div>
      <div className="font-serif text-base mt-0.5">{value}</div>
    </div>
  );
}
