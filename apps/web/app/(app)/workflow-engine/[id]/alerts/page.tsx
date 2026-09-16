'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { workflowEngineApi, type WfAlertRule } from '@/lib/api-ext';
import { AlertRuleForm } from '@/components/workflow-engine/alerts/alert-rule-form';
import { AlertRuleList } from '@/components/workflow-engine/alerts/alert-rule-list';

/**
 * /workflow-engine/[id]/alerts
 *
 * Per-workflow alert rules CRUD. Lists rules scoped to this workflow (or with
 * workflowId=null, meaning tenant-wide that still apply to this workflow).
 * Opens a create/edit form in-place.
 */
export default function WorkflowAlertsPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;

  const [wf, setWf] = useState<any>(null);
  const [rules, setRules] = useState<WfAlertRule[]>([]);
  const [editing, setEditing] = useState<WfAlertRule | null>(null);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    workflowEngineApi.get(id).then(setWf).catch(() => setWf(null));
    workflowEngineApi.alertRules
      .list(id)
      .then(setRules)
      .catch(() => setRules([]))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const handleSaved = (saved: WfAlertRule) => {
    setEditing(null);
    setCreating(false);
    load();
  };

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1100px] mx-auto">
      <div className="flex items-center justify-between mb-4">
        <div className="min-w-0">
          <button
            onClick={() => router.push(`/workflow-engine/${id}`)}
            className="text-sm text-ink-500 hover:text-ink-900 mb-1"
          >
            ← 返回工作流
          </button>
          <h1 className="text-2xl font-semibold flex items-center gap-2 truncate">
            告警规则 · {wf?.name ?? '加载中…'}
          </h1>
          <p className="text-sm text-ink-500 mt-0.5">
            失败率 / SLA 延迟 / 死信增长 / 触发器死寂 — 越线时通过通知中心 + SSE 通知
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`/workflow-engine/${id}/analytics`}
            className="text-sm border border-ink-200 px-3 py-2 rounded hover:bg-cream-50"
          >
            分析仪表盘
          </Link>
          {!creating && !editing && (
            <button
              onClick={() => setCreating(true)}
              className="bg-claude-orange text-white px-4 py-2 rounded text-sm"
            >
              + 新建规则
            </button>
          )}
        </div>
      </div>

      {(creating || editing) && (
        <div className="mb-5">
          <AlertRuleForm
            initial={editing}
            workflowId={id}
            onSaved={handleSaved}
            onCancel={() => { setCreating(false); setEditing(null); }}
          />
        </div>
      )}

      {loading ? (
        <div className="text-sm text-ink-400">加载中…</div>
      ) : (
        <AlertRuleList
          rules={rules}
          workflowId={id}
          onEdit={(r) => { setCreating(false); setEditing(r); }}
          onRefresh={load}
        />
      )}
    </div>
  );
}
