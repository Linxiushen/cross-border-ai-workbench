'use client';

import { useRef, useState } from 'react';
import { ArrowRight, Check, CircleAlert, Image as ImageIcon, RefreshCw } from 'lucide-react';
import { FEATURES } from '@linkfox/shared';
import { projectsApi, type TaskActivity, type TaskDetail, type TaskImageJobSummary } from '@/lib/workstation-projects-api';
import { latestArtifacts, shouldPollTaskActivity, taskStage } from '@/lib/workstation-delivery';
import { friendlyError } from '@/lib/error-message';
import { Button, Chip, LoadingRow } from '@/components/ui/primitives';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DELIVERY_LINK, DeliveryError } from './delivery-ui';

// Intent: an ecommerce operator sees where this SKU is blocked and the next
// concrete action. The current stage owns the lavender accent; cream/ink builds
// the rail. Real counts use 14px weight, metadata 11px; 4px rhythm, 44px actions.
export function TaskStageGuide({ task, imagesPending }: { task: TaskDetail; imagesPending: boolean }) {
  const stage = taskStage(task.status);
  const current = latestArtifacts(task.artifacts);
  const approved = current.filter((item) => item.reviewStatus === 'approved').length;
  const guidance = {
    draft: ['核对资料，确认执行方案', '检查商品事实、原图和交付要求。保存修改后确认方案，才会开放执行。', '核对方案', '#task-execution'],
    ready: ['方案就绪，选择执行方式', '进入 Agent 对话显式启动，或在任务画布中创作并保存真实产物。', '进入执行区', '#task-execution'],
    running: ['任务正在执行', '对话中查看输出与工具确认。离开后可重新打开任务，同步真实进度。', '查看执行', '#task-execution'],
    review: ['检查最新产物并留下审核意见', '通过后才算验收；需要修改时，记录具体意见并保留新版本。', '审核产物', '#task-artifacts'],
    completed: ['本次交付已验收', '当前最新产物均已通过审核。继续修改请创建修订版，历史版本继续保留。', '查看交付', '#task-artifacts'],
    failed: ['执行中断，先核对失败原因', '检查错误和图片原任务状态。确认恢复方案后继续，避免重复提交已受理的生成。', '检查并恢复', '#task-execution'],
    canceled: ['任务已停止，资料和已有产物保留', '如需继续，核对方案与原任务状态后重新确认；不会自动重新生成。', '核对恢复方案', '#task-execution'],
  }[task.status];
  return <section className="material-inset mt-5 rounded-2xl p-4 sm:p-5" aria-labelledby="task-next-action">
    <ol className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="商品交付阶段">{['资料与方案', '执行与创作', '产物审核', '交付验收'].map((label, index) => <li key={label} aria-current={index === stage ? 'step' : undefined} className={`flex min-h-11 items-center gap-2 rounded-xl px-3 text-xs ${index === stage ? 'tone-lavender font-semibold text-ink-900' : 'text-ink-500'}`}><span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] tabular-nums ${index < stage || task.status === 'completed' ? 'bg-ink-900 text-white' : 'bg-white/70 text-ink-500'}`}>{index < stage || task.status === 'completed' ? <Check size={12} aria-hidden /> : index + 1}</span>{label}</li>)}</ol>
    <div className="flex flex-wrap items-center justify-between gap-4"><div className="min-w-0 flex-1"><h2 id="task-next-action" className="text-sm font-semibold text-ink-900">{guidance[0]}</h2><p className="mt-2 max-w-3xl text-xs leading-6 text-ink-600">{guidance[1]}</p><p className="mt-2 text-[11px] tabular-nums text-ink-500">{task.project.sourceAssetIds.length} 份源文件 · {current.length} 份最新产物 · {approved} 份已通过{imagesPending ? ' · 图片仍在处理，完成后再核对交付' : ''}</p></div><a href={guidance[3]} className={DELIVERY_LINK}>{guidance[2]}<ArrowRight size={13} aria-hidden /></a></div>
  </section>;
}

// Image status is a ledger, not an invented progress bar. Source handles stay
// secondary; only the server can offer original-job recovery.
export function TaskImageActivity({ activity, loading, error, lastLoadedAt, paused, failures, refresh }: {
  activity: TaskActivity | null;
  loading: boolean;
  error: string | null;
  lastLoadedAt: number | null;
  paused: boolean;
  failures: number;
  refresh: () => Promise<unknown>;
}) {
  const active = activity ? shouldPollTaskActivity(activity) : false;
  const jobs = activity?.imageJobs ?? [];
  return <section className="mt-5 min-w-0 rounded-2xl border border-cream-300/70 p-4 sm:p-5" aria-labelledby="image-activity-title"><div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><h2 id="image-activity-title" className="flex items-center gap-2 text-sm font-semibold text-ink-800"><ImageIcon size={15} aria-hidden />图片生成与归档</h2><p className="mt-1 text-[11px] leading-5 text-ink-500">{paused ? '页面在后台，自动同步已暂停' : error ? failures > 0 && active ? '同步暂时失败，正在降低查询频率重试' : '状态暂不可用，可手动重试' : active ? '有任务处理中，页面可见时自动同步' : '暂无运行中的任务，状态变化时可手动同步'}{lastLoadedAt ? ` · 最近同步 ${new Date(lastLoadedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}</p></div><Button variant="ghost" size="sm" className="min-h-11" disabled={loading} onClick={() => void refresh()}><RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden />同步图片状态</Button></div>
    {error && <div role="alert" className="mt-3 flex items-start gap-2 rounded-xl bg-cream-100 p-3 text-xs leading-6 text-ink-600"><CircleAlert size={14} className="mt-1 shrink-0" aria-hidden />{error}</div>}
    {!activity && loading ? <LoadingRow label="正在读取图片任务…" /> : jobs.length ? <><ul className="mt-3 divide-y divide-cream-200">{jobs.slice(0, 3).map((job) => <ImageJobRow key={job.id} job={job} refresh={refresh} />)}</ul>{jobs.length > 3 && <details className="mt-2"><summary className="min-h-11 cursor-pointer rounded-xl px-3 py-3 text-xs text-ink-500">查看其余 {jobs.length - 3} 个图片任务</summary><ul className="divide-y divide-cream-200">{jobs.slice(3).map((job) => <ImageJobRow key={job.id} job={job} refresh={refresh} />)}</ul></details>}{activity?.hasMoreImageJobs && <p className="mt-3 text-[11px] text-ink-400">仅展示最近 20 个图片任务；自动同步仍涵盖全部正在处理的图片。</p>}</> : !error && <p className="mt-3 text-xs leading-6 text-ink-500">还没有关联图片任务。可在任务创作画布中使用已配置的真实图片服务。</p>}
  </section>;
}

const IMAGE_STATUS = { queued: '排队中', running: '生成处理中', done: '生成已完成', failed: '处理失败', canceled: '已取消' } as const;
const RECOVERY_GUIDANCE: Record<string, string> = {
  IMAGE_SUBMISSION_UNKNOWN: '供应商是否已受理尚未确认。先核对供应商记录，当前任务不会自动重新提交生成。',
  IMAGE_RECOVERY_REQUIRED: '供应商已受理原任务，查询过程被中断。可用时通过“查询原任务”恢复，不新建生成任务。',
  PROVIDER_TASK_FAILED: '供应商已明确返回失败。核对原因后再决定后续处理，原任务查询不会重新生成。',
};
function ImageJobRow({ job, refresh }: { job: TaskImageJobSummary; refresh: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const reconcile = async () => {
    if (inFlight.current || !job.canReconcile) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    try {
      if (!await confirmDialog({ title: '查询并恢复原图片任务？', body: '将查询已保留的供应商任务 ID，不重新提交生成请求。系统可能按原任务重新预占本地积分，并在结果归档后结算；请先核对供应商记录。', confirmText: '查询原任务' })) return;
      await projectsApi.reconcileImageJob(job.id);
      await refresh();
    } catch (failure) { setError(friendlyError(failure)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <li className="min-w-0 py-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-medium text-ink-800">{FEATURES.find((item) => item.code === job.featureCode)?.label || '图片任务'}</h3><Chip tone={job.status === 'failed' ? 'danger' : job.status === 'done' ? 'success' : 'neutral'}>{IMAGE_STATUS[job.status]}</Chip></div><p className="mt-2 text-xs tabular-nums text-ink-600">{job.outputCount > 0 ? `已收到 ${job.outputCount} 个结果 · ${job.archivedCount} 个已归档` : '尚未收到生成结果'}</p><p className="mt-1 text-[11px] leading-5 text-ink-400">{job.providerName || '服务处理中'} · 提交于 <time dateTime={job.queuedAt}>{new Date(job.queuedAt).toLocaleString('zh-CN', { hour12: false })}</time></p></div>{job.canReconcile && <Button variant="secondary" size="sm" className="min-h-11" loading={busy} onClick={() => void reconcile()}><RefreshCw size={13} aria-hidden />查询原任务</Button>}</div>
    {job.errorMsg && <p className="mt-2 break-words text-xs leading-6 text-ink-600"><CircleAlert size={13} className="mr-1 inline-block" aria-hidden />{job.errorMsg}</p>}
    {job.errorCode && RECOVERY_GUIDANCE[job.errorCode] && <p className="mt-2 text-xs leading-6 text-ink-600">{RECOVERY_GUIDANCE[job.errorCode]}</p>}
    {job.status === 'done' && job.archivedCount < job.outputCount && <p className="mt-2 text-xs leading-6 text-ink-600">部分结果尚未归档，临时供应商地址不能作为长期交付，请检查原任务。</p>}
    <details className="mt-1"><summary className="min-h-11 cursor-pointer py-3 text-[11px] text-ink-400">任务来源与时间</summary>
      <dl className="space-y-1 break-all text-[11px] leading-5 text-ink-500">
        <div className="flex flex-wrap gap-x-1"><dt>本地任务：</dt><dd className="font-mono">{job.id}</dd></div>
        {job.providerTaskId && <div className="flex flex-wrap gap-x-1"><dt>供应商原任务：</dt><dd className="font-mono">{job.providerTaskId}</dd></div>}
        {job.startedAt && <div className="flex flex-wrap gap-x-1"><dt>开始：</dt><dd>{new Date(job.startedAt).toLocaleString('zh-CN', { hour12: false })}</dd></div>}
        {job.finishedAt && <div className="flex flex-wrap gap-x-1"><dt>结束：</dt><dd>{new Date(job.finishedAt).toLocaleString('zh-CN', { hour12: false })}</dd></div>}
        {job.errorCode && <div className="flex flex-wrap gap-x-1"><dt>错误记录：</dt><dd>{job.errorCode}</dd></div>}
      </dl>
    </details>{error && <DeliveryError message={error} />}
  </li>;
}
