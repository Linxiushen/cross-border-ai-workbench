'use client';

import { useMemo } from 'react';
import { fmtDate, fmtDateTime } from '@/lib/api-ext';
import { TableCardStack } from '@/components/ui/table-card-stack';

const DSAR_STATUS_COLOR: Record<string, string> = {
  received: 'bg-cream-200 text-ink-600',
  verifying: 'bg-amber-100 text-amber-700',
  processing: 'bg-blue-100 text-blue-700',
  completed: 'bg-emerald-100 text-emerald-700',
  rejected: 'bg-red-100 text-red-700',
};

export function DsarTable({
  rows,
  onProcess,
  empty,
}: {
  rows: any[];
  onProcess: (r: any) => void;
  empty: React.ReactNode;
}) {
  const columns = useMemo(
    () => [
      {
        key: 'subjectEmail',
        label: '主体',
        mobileEmphasis: 'title' as const,
        render: (r: any) => <span className="text-ink-900">{r.subjectEmail}</span>,
      },
      {
        key: 'type',
        label: '类型',
        render: (r: any) => <span className="text-xs">{r.type}</span>,
      },
      {
        key: 'status',
        label: '状态',
        mobileEmphasis: 'subtitle' as const,
        render: (r: any) => (
          <span className={`text-xs px-1.5 py-0.5 rounded ${DSAR_STATUS_COLOR[r.status]}`}>
            {r.status}
          </span>
        ),
      },
      {
        key: 'dueAt',
        label: '截止',
        render: (r: any) => {
          const overdue =
            new Date(r.dueAt) < new Date() && !['completed', 'rejected'].includes(r.status);
          return (
            <span className={`text-xs ${overdue ? 'text-red-600 font-medium' : 'text-ink-500'}`}>
              {fmtDate(r.dueAt)}
              {overdue ? ' (超期)' : ''}
            </span>
          );
        },
      },
      {
        key: 'action',
        label: '',
        className: 'text-right',
        render: (r: any) =>
          ['received', 'verifying', 'processing'].includes(r.status) && r.type !== 'rectify' ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onProcess(r);
              }}
              className="text-xs text-claude-orange hover:underline"
            >
              执行
            </button>
          ) : null,
      },
    ],
    [onProcess],
  );
  return (
    <TableCardStack<any>
      columns={columns}
      rows={rows}
      rowKey={(r) => r.id}
      emptyState={empty}
    />
  );
}

export function RetentionTable({
  rows,
  onRun,
  empty,
}: {
  rows: any[];
  onRun: (id: string) => void;
  empty: React.ReactNode;
}) {
  const columns = useMemo(
    () => [
      {
        key: 'dataType',
        label: '数据类型',
        mobileEmphasis: 'title' as const,
        render: (p: any) => <span className="font-mono text-xs">{p.dataType}</span>,
      },
      {
        key: 'retentionDays',
        label: '保留天数',
        mobileEmphasis: 'subtitle' as const,
        className: 'text-right',
        render: (p: any) => <span>{p.retentionDays}d</span>,
      },
      {
        key: 'enabled',
        label: '启用',
        render: (p: any) => <span>{p.enabled ? '✓' : '✗'}</span>,
      },
      {
        key: 'lastRunAt',
        label: '上次清理',
        render: (p: any) => (
          <span className="text-xs text-ink-500">
            {p.lastRunAt ? `${fmtDate(p.lastRunAt)} (${p.lastDeletedCount ?? 0})` : '从未'}
          </span>
        ),
      },
      {
        key: 'action',
        label: '',
        className: 'text-right',
        render: (p: any) => (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onRun(p.id);
            }}
            className="text-xs text-claude-orange hover:underline"
          >
            立即清理
          </button>
        ),
      },
    ],
    [onRun],
  );
  return (
    <TableCardStack<any>
      columns={columns}
      rows={rows}
      rowKey={(p) => p.id}
      emptyState={empty}
    />
  );
}

export function AuditTable({ rows, empty }: { rows: any[]; empty: React.ReactNode }) {
  const columns = useMemo(
    () => [
      {
        key: 'createdAt',
        label: '时间',
        mobileEmphasis: 'subtitle' as const,
        render: (l: any) => <span className="text-xs">{fmtDateTime(l.createdAt)}</span>,
      },
      {
        key: 'actor',
        label: '操作人',
        mobileEmphasis: 'title' as const,
        render: (l: any) => (
          <span className="text-xs">{l.actorEmail ?? l.actorUserId ?? '—'}</span>
        ),
      },
      {
        key: 'action',
        label: '动作',
        render: (l: any) => (
          <span className="text-xs px-1.5 py-0.5 rounded bg-cream-100">{l.action}</span>
        ),
      },
      {
        key: 'resource',
        label: '资源',
        render: (l: any) => (
          <span className="text-xs font-mono">
            {l.resourceType}
            {l.resourceId ? `:${l.resourceId.slice(0, 8)}` : ''}
          </span>
        ),
      },
      {
        key: 'ip',
        label: 'IP',
        mobileVisible: false,
        render: (l: any) => <span className="text-xs text-ink-500">{l.ip ?? '—'}</span>,
      },
    ],
    [],
  );
  return (
    <TableCardStack<any>
      columns={columns}
      rows={rows}
      rowKey={(l) => l.id}
      emptyState={empty}
    />
  );
}
