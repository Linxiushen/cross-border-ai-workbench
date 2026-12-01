import type { ArtifactKind, TaskActivity, TaskStatus, WorkstationArtifact } from './workstation-projects-api';

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  draft: '待确认方案', ready: '待执行', running: '执行中', review: '待审核', completed: '已验收', failed: '执行失败', canceled: '已停止',
};
export const REVIEW_LABELS = { pending: '待审核', approved: '已通过', changes_requested: '需修改' } as const;
export const TEMPLATE_OPTIONS = [
  { key: 'product-suite', title: '商品套图', description: '原图与真实卖点 → 画面方案 → 创作与归档', goal: '基于商品原图与已确认卖点规划商品套图，注明每张图的用途、文案、构图和待补资料。生成图片前检查实际媒体服务是否可用，保留产物来源。' },
  { key: 'listing-optimization', title: 'Listing 优化', description: '商品事实 → 目标市场 → 可审核的 Listing', goal: '基于已确认的商品资料，面向目标市场优化标题、要点和描述；标注信息缺口与需要人工核实的宣称，交付可审核的 Listing 草稿。' },
  { key: 'operations-report', title: '经营日报', description: '真实报表 → 指标核对 → 行动建议', goal: '根据提供的经营报表汇总指标、异常和行动建议。注明数据来源、统计区间与缺失项；没有真实数据时仅列出待补清单，不编造指标。' },
  { key: 'custom', title: '自定义任务', description: '定义目标、方案与交付物', goal: '' },
] as const;

/** Older approvals never override a newer revision of the same deliverable. */
export function latestArtifacts(artifacts: readonly WorkstationArtifact[]): WorkstationArtifact[] {
  const groups = new Map<string, WorkstationArtifact>();
  for (const artifact of artifacts) {
    const existing = groups.get(artifact.artifactKey);
    if (!existing || artifact.version > existing.version) groups.set(artifact.artifactKey, artifact);
  }
  return [...groups.values()];
}

export function canRunTask(status: TaskStatus): boolean {
  return status === 'ready' || status === 'review';
}

export function canReviewArtifact(status: TaskStatus, artifact: WorkstationArtifact, latest: WorkstationArtifact): boolean {
  return status === 'review' && artifact.id === latest.id;
}

export function shouldPollTaskActivity(activity: TaskActivity): boolean {
  return activity.status === 'running' || activity.hasActiveImages;
}

export function taskActivityNeedsDetail(activity: TaskActivity, task: { id: string; version: number; project: { version: number } }): boolean {
  return activity.taskId === task.id && (activity.taskVersion > task.version || activity.projectVersion > task.project.version);
}

export function taskStage(status: TaskStatus): number {
  if (status === 'draft') return 0;
  if (status === 'ready' || status === 'running' || status === 'failed' || status === 'canceled') return 1;
  if (status === 'review') return 2;
  return 3;
}

export function mergeTaskEditor(
  base: { plan: string; goal: string },
  local: { plan: string; goal: string },
  incoming: { plan: string; goal: string },
): { plan: string; goal: string; conflict: boolean } {
  const clean = local.plan === base.plan && local.goal === base.goal;
  const matches = local.plan === incoming.plan && local.goal === incoming.goal;
  return clean || matches ? { ...incoming, conflict: false } : { ...local, conflict: true };
}

export function parseArtifactContent(kind: ArtifactKind, text: string): unknown {
  if (kind === 'markdown') {
    if (!text.trim()) throw new Error('请输入产物内容');
    return text;
  }
  if (!text.trim()) throw new Error('请输入有效的 JSON 内容');
  try { return JSON.parse(text); }
  catch { throw new Error('JSON 格式有误，请检查后保存'); }
}

export function artifactEditorText(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content, null, 2) ?? '';
}

export function deliveryFilename(title: string, extension: string): string {
  const safe = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 80) || 'task';
  return `${safe}.${extension}`;
}
