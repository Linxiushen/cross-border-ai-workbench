'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Image as ImageIcon, RefreshCw } from 'lucide-react';
import { projectsApi, type TaskDetail } from '@/lib/workstation-projects-api';
import { friendlyError } from '@/lib/error-message';
import { canRunTask, mergeTaskEditor, shouldPollTaskActivity, taskActivityNeedsDetail } from '@/lib/workstation-delivery';
import { Button, Card, Chip, Field, LoadingRow, PageContainer, PageHeader } from '@/components/ui/primitives';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { useUnsavedDelivery } from '@/components/workstation/use-unsaved-delivery';
import { useTaskPlanDraft } from '@/components/workstation/use-task-plan-draft';
import { DELIVERY_LINK, DELIVERY_TEXTAREA, DeliveryError, InitialDeliveryLoading, ProductContext, TaskStatusChip, useDeliveryResource } from '@/components/workstation/delivery-ui';
import { ArtifactWorkspace } from '@/components/workstation/artifact-workspace';
import { TaskImageActivity, TaskStageGuide } from '@/components/workstation/task-activity';
const TaskAgent = dynamic(() => import('@/components/agent/agent-chat').then((module) => module.AgentChat), { loading: () => <LoadingRow label="正在加载 Agent 工作区…"/> });
// The SKU rail ties brief, plan and artifact together. Execution stays in a
// narrower left pane; the result gets the larger reading surface. On mobile
// they stack in production order, with 44px controls and native keyboard focus.
export default function TaskWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const loader = useCallback((signal: AbortSignal) => projectsApi.getTask(id, signal), [id]);
  const resource = useDeliveryResource(loader, { suspendWhenHidden: true });
  const taskForPolling = useRef(resource.data);
  taskForPolling.current = resource.data;
  const retryWhileUnknown = useCallback(() => taskForPolling.current?.status === 'running', []);
  const activityLoader = useCallback((signal: AbortSignal) => projectsApi.getTaskActivity(id, signal), [id]);
  const activity = useDeliveryResource(activityLoader, { pollWhen: shouldPollTaskActivity, refreshOnFocus: true, retryWhileUnknown });
  const task = resource.data;
  const activityData = activity.data?.taskId === id ? activity.data : null;
  useEffect(() => {
    if (task?.id === id) void activity.discoverOnce();
  }, [id, task?.id, activity.discoverOnce]);
  const pendingDetail = useRef<string | null>(null);
  useEffect(() => {
    if (!task || !activityData || !taskActivityNeedsDetail(activityData, task)) return;
    const versionKey = `${task.id}:${activityData.taskVersion}:${activityData.projectVersion}`;
    if (pendingDetail.current === versionKey) return;
    pendingDetail.current = versionKey;
    void resource.reload().finally(() => { if (pendingDetail.current === versionKey) pendingDetail.current = null; });
  }, [activityData, task?.id, task?.version, task?.project.version, resource.reload]);
  const refreshAll = useCallback(async () => {
    const [detail] = await Promise.all([resource.reload(), activity.reload()]);
    return detail;
  }, [resource.reload, activity.reload]);
  return (
    <PageContainer width="canvas">
      <Link href={task ? `/workstation/projects/${encodeURIComponent(task.projectId)}` : '/workstation'} className="mb-4 inline-flex min-h-11 items-center gap-2 text-xs text-ink-500 hover:text-ink-900">
        <ArrowLeft size={14} aria-hidden />{task ? task.project.name : '商品工作站'}
      </Link>
      {!task ? resource.error ? <DeliveryError message={resource.error} retry={() => void refreshAll()} /> : <InitialDeliveryLoading label="正在读取交付任务…" /> : <>
        <PageHeader eyebrow="DELIVERY WORKSPACE" title={<span className="break-words">{task.title}</span>} subtitle={task.goal} actions={<>
          <TaskStatusChip status={task.status} />
          <Button variant="secondary" disabled={resource.loading || activity.loading} onClick={() => void refreshAll()}>
            <RefreshCw size={14} className={resource.loading || activity.loading ? 'animate-spin' : ''} aria-hidden />同步状态
          </Button>
        </>} />
        <ProductContext project={task.project} linked />
        <TaskStageGuide task={task} imagesPending={activityData?.hasActiveImages ?? false} />
        {task.projectSnapshot && <details className="mt-3 rounded-xl bg-cream-100 px-4 py-2">
          <summary className="min-h-11 cursor-pointer py-3 text-xs text-ink-500">本次执行使用资料快照 v{task.projectSnapshot.version} · 当前商品资料 v{task.project.version}</summary>
          <p className="pb-3 whitespace-pre-wrap break-words text-xs leading-6 text-ink-600">{task.projectSnapshot.facts || '此版本未填写商品事实'}</p>
        </details>}
        {resource.error && <div className="mt-4"><DeliveryError message={resource.error} retry={() => void refreshAll()} /></div>}
        <TaskImageActivity activity={activityData} loading={activity.loading} error={activity.error} lastLoadedAt={activity.lastLoadedAt} paused={activity.paused} failures={activity.failures} refresh={activity.reload} />
        <div className="mt-7 grid min-w-0 items-start gap-7 xl:grid-cols-[minmax(340px,.9fr)_minmax(0,1.15fr)]">
          <TaskExecution key={id} task={task} reload={refreshAll} />
          <div id="task-artifacts" className="min-w-0 scroll-mt-4"><ArtifactWorkspace task={task} reload={refreshAll} /></div>
        </div>
      </>}
    </PageContainer>
  );
}
function TaskExecution({ task, reload }: {
    task: TaskDetail;
    reload: () => Promise<unknown>;
}) {
    const [panel, setPanel] = useState<'plan' | 'agent'>('plan');
    const [agentLoaded, setAgentLoaded] = useState(false);
    const [plan, setPlan] = useState(task.plan);
    const [goal, setGoal] = useState(task.goal);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [remotePlanChanged, setRemotePlanChanged] = useState(false);
    const editorBase = useRef({ plan: task.plan, goal: task.goal });
    const editorLocal = useRef({ plan, goal });
    editorLocal.current = { plan, goal };
    const canExecute = canRunTask(task.status) || task.status === 'running';
    const canEdit = task.status !== 'running' && task.status !== 'completed';
    const dirty = plan !== task.plan || goal !== task.goal;
    const mutationLock = useRef(false);
    useEffect(() => {
        const incoming = { plan: task.plan, goal: task.goal };
        const merged = mergeTaskEditor(editorBase.current, editorLocal.current, incoming);
        setPlan(merged.plan); setGoal(merged.goal); setRemotePlanChanged(merged.conflict);
        editorBase.current = incoming;
    }, [task.plan, task.goal]);
    const { restored: draftRestored, clearCheckpoint } = useTaskPlanDraft(
        task.id,
        { plan: task.plan, goal: task.goal, version: task.version },
        { plan, goal },
        (recovered) => { setPlan(recovered.plan); setGoal(recovered.goal); setRemotePlanChanged(recovered.conflict); },
    );
    const requestDiscard = useUnsavedDelivery(dirty, busy, () => clearCheckpoint());
    const resetPlan = () => {
        clearCheckpoint({ plan: task.plan, goal: task.goal, version: task.version });
        setPlan(task.plan); setGoal(task.goal); setRemotePlanChanged(false); setError(null);
        editorBase.current = { plan: task.plan, goal: task.goal };
        editorLocal.current = editorBase.current;
    };
    const updatePlan = async (confirm: boolean) => {
        if (mutationLock.current)
            return;
        mutationLock.current = true;
        setBusy(true);
        setError(null);
        let savedPlan = false;
        try {
            if (remotePlanChanged && !await confirmDialog({ title: '以本机修改保存方案？', body: '其他窗口更新了任务方案。当前编辑已保留；继续将以本机稿保存为新的任务方案。建议先核对最新内容。', confirmText: '保存本机稿' })) return;
            const updated = dirty ? await projectsApi.updateTask(task.id, { expectedVersion: task.version, goal: goal.trim(), plan: plan.trim() }) : task;
            savedPlan = dirty;
            setPlan(updated.plan); setGoal(updated.goal);
            editorBase.current = { plan: updated.plan, goal: updated.goal };
            editorLocal.current = editorBase.current;
            clearCheckpoint({ plan: updated.plan, goal: updated.goal, version: updated.version });
            if (confirm)
                await projectsApi.confirmPlan(task.id, updated.version);
            toast.success(confirm ? '方案已确认，可以进入 Agent 执行' : '方案已保存');
            await reload();
            setRemotePlanChanged(false);
            if (confirm) {
                setAgentLoaded(true);
                setPanel('agent');
            }
        }
        catch (failure) {
            setError(friendlyError(failure));
            // A successful edit followed by an unavailable confirmation must
            // refresh its version before the user retries the confirmation.
            if (savedPlan) await reload();
        }
        finally {
            mutationLock.current = false;
            setBusy(false);
        }
    };
    const activateAgent = () => { if (!canExecute || dirty)
        return; setAgentLoaded(true); setPanel('agent'); };
    return <section id="task-execution" className="min-w-0 scroll-mt-4" aria-label="方案与执行" onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's' && !event.nativeEvent.isComposing) { event.preventDefault(); if (canEdit && dirty && goal.trim() && plan.trim()) void updatePlan(false); } }}><Card className="overflow-hidden"><div className="flex items-center justify-between gap-2 border-b border-cream-200 p-3"><div className="flex gap-1"><button type="button" className={`${DELIVERY_LINK} !min-h-11 !border-transparent !shadow-none ${panel === 'plan' ? '!bg-cream-200' : '!bg-transparent'}`} aria-pressed={panel === 'plan'} onClick={() => setPanel('plan')}>任务方案</button><button type="button" className={`${DELIVERY_LINK} !min-h-11 !border-transparent !shadow-none ${panel === 'agent' ? '!bg-cream-200' : '!bg-transparent'}`} aria-pressed={panel === 'agent'} disabled={!canExecute || dirty} onClick={activateAgent}>Agent 对话</button></div><Chip>{task.planSource === 'template' ? '业务模板方案' : '人工修改方案'}</Chip></div>
    <div className={panel === 'plan' ? 'space-y-5 p-5' : 'hidden'}>
      {remotePlanChanged && <div role="alert" className="rounded-xl bg-cream-100 p-4 text-xs leading-6 text-ink-600">其他窗口更新了方案，本机编辑已保留。核对后可保存本机稿，或载入最新方案。<Button variant="secondary" size="sm" className="mt-3 min-h-11" onClick={() => void requestDiscard(resetPlan)}>载入最新方案</Button></div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-ink-500" role="status">{busy ? '正在保存方案…' : dirty ? `${draftRestored ? '已恢复此标签页未保存的修改' : '有未保存的修改'} · Ctrl / ⌘ + S 保存` : '方案已同步'}</p>
        {dirty && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void requestDiscard(resetPlan)}>撤销修改</Button>}
      </div>
      <p className="text-xs leading-6 text-ink-500">先核对输入、执行步骤和验收标准。模板方案不会自动调用模型或扣费，确认后再启动 Agent。</p>
      <Field label="交付目标"><textarea rows={4} maxLength={12000} className={DELIVERY_TEXTAREA} value={goal} disabled={!canEdit || busy} onChange={(event) => setGoal(event.target.value)}/></Field>
      <Field label="执行方案" hint={`方案来源：${task.planSource === 'template' ? '确定性业务模板' : '人工编辑'} · 任务版本 v${task.version}`}><textarea rows={15} maxLength={16000} className={DELIVERY_TEXTAREA} value={plan} disabled={!canEdit || busy} onChange={(event) => setPlan(event.target.value)}/></Field>
      {task.error && <DeliveryError message={task.error}/>}{error && <DeliveryError message={error} retry={() => void reload()}/>}
      {task.status === 'completed' ? <div className="rounded-2xl bg-cream-100 p-4 text-xs leading-6 text-ink-600"><Check size={15} className="mb-2 text-emerald-700" aria-hidden/>当前产物已通过审核。要继续修改，请在右侧创建产物修订版，重新进入审核。</div> : task.status === 'running' ? <p className="text-xs leading-6 text-ink-500">Agent 正在执行；可切换对话查看输出或停止生成，再同步任务状态。</p> : <div className="flex flex-wrap justify-end gap-2">{dirty && <Button variant="secondary" aria-keyshortcuts="Control+S Meta+S" loading={busy} disabled={!goal.trim() || !plan.trim()} onClick={() => void updatePlan(false)}>保存方案</Button>}{task.status === 'draft' || task.status === 'failed' || task.status === 'canceled' || dirty ? <Button loading={busy} disabled={!goal.trim() || !plan.trim()} onClick={() => void updatePlan(true)}><Check size={14} aria-hidden/>确认方案</Button> : <Button onClick={activateAgent}>进入执行<ArrowRight size={14} aria-hidden/></Button>}</div>}
    </div>
    {agentLoaded && canExecute && <div className={panel === 'agent' ? 'h-[680px] min-h-0 sm:h-[760px]' : 'hidden'}><TaskAgentSession key={task.id} task={task} reload={reload}/></div>}
  </Card><div className="mt-3 flex flex-wrap gap-2"><Link href={`/studio/native?taskId=${encodeURIComponent(task.id)}`} className={DELIVERY_LINK}><ImageIcon size={14} aria-hidden/>任务创作画布</Link>{task.conversationId && <Link href={`/chat?c=${encodeURIComponent(task.conversationId)}&taskId=${encodeURIComponent(task.id)}`} className={DELIVERY_LINK}>全屏对话<ArrowRight size={13} aria-hidden/></Link>}</div><p className="mt-3 text-[11px] leading-5 text-ink-400">模型与 MCP 在对话中选择。生成依赖已配置服务，写入外部平台仍需对应授权与审批。</p><MiaodaBridge task={task} reload={reload} blocked={dirty}/></section>;
}
function TaskAgentSession({ task, reload }: { task: TaskDetail; reload: () => Promise<unknown> }) {
  const [initialConversationId] = useState(task.conversationId || undefined);
  return <TaskAgent taskId={task.id} conversationId={initialConversationId} initialPrompt={`请按已确认的任务方案执行：${task.title}。核对可用工具和所需资料，明确标注缺失项，完成后将可审核的结果归档为任务产物。`} onConversationCreated={() => void reload()} onRunSettled={() => void reload()} />;
}

function MiaodaBridge({ task, reload, blocked }: {
    task: TaskDetail;
    reload: () => Promise<unknown>;
    blocked: boolean;
}) {
    const loader = useCallback((signal: AbortSignal) => projectsApi.miaodaStatus(signal), []);
    const resource = useDeliveryResource(loader);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const available = resource.data?.available && canRunTask(task.status) && !blocked;
    const submit = async () => {
        if (!available || busy)
            return;
        if (!await confirmDialog({ title: '提交到妙搭应用？', body: '将把当前项目的商品事实、任务目标与方案发送到管理员配置的已发布 HTTP 应用。应用响应会保存为待审核产物。请核对要发送的资料。', confirmText: '确认提交' }))
            return;
        setBusy(true);
        setError(null);
        try {
            await projectsApi.runMiaoda(task.id, task.version);
            await reload();
        }
        catch (failure) {
            setError(friendlyError(failure));
        }
        finally {
            setBusy(false);
        }
    };
    return <div className="material-inset mt-5 rounded-2xl p-4"><h3 className="text-xs font-semibold text-ink-700">妙搭应用接口</h3><p className="mt-2 text-[11px] leading-5 text-ink-500">{resource.loading ? '正在检查应用连接…' : resource.error ? '连接状态暂不可用，请刷新重试。' : resource.data?.message || '等待管理员配置应用接口。'}</p><p className="mt-1 text-[11px] leading-5 text-ink-400">连接已发布应用的 HTTP 接口，响应保存到当前任务。</p><Button size="sm" variant="secondary" className="mt-3 min-h-11" disabled={!available || busy || resource.loading} loading={busy} onClick={() => void submit()}>提交到妙搭应用<ArrowRight size={13} aria-hidden/></Button>{resource.error && <Button size="sm" variant="ghost" className="ml-2 mt-3 min-h-11" onClick={() => void resource.reload()}>重试连接</Button>}{error && <div className="mt-3"><DeliveryError message={error} retry={() => void reload()}/></div>}</div>;
}
