'use client';

import React from 'react';
import { cn } from '@/lib/cn';

export interface TableCardStackColumn<R> {
  key: string;
  label: React.ReactNode;
  render?: (row: R) => React.ReactNode;
  mobileVisible?: boolean;
  mobileEmphasis?: 'title' | 'subtitle' | 'body';
  className?: string;
  // a11y: if consumers render their own clickable <th> content, pass `sortable` to opt-in
  // to aria-sort. `sortDir` then drives ascending/descending; absence with sortable → none.
  sortable?: boolean;
  sortDir?: 'asc' | 'desc';
}

interface TableCardStackProps<R> {
  columns: Array<TableCardStackColumn<R>>;
  rows: R[];
  rowKey: (row: R) => string;
  onRowClick?: (row: R) => void;
  emptyState?: React.ReactNode;
  className?: string;
}

function readCell<R>(col: TableCardStackColumn<R>, row: R): React.ReactNode {
  if (col.render) return col.render(row);
  const v = (row as Record<string, unknown>)[col.key];
  if (v == null) return null;
  return v as React.ReactNode;
}

function ariaSortFor<R>(
  col: TableCardStackColumn<R>,
): 'ascending' | 'descending' | 'none' | undefined {
  if (!col.sortable) return undefined;
  if (col.sortDir === 'asc') return 'ascending';
  if (col.sortDir === 'desc') return 'descending';
  return 'none';
}

function handleActivateKey(e: React.KeyboardEvent, fn: () => void) {
  if (e.key === 'Enter') {
    e.preventDefault();
    fn();
  } else if (e.key === ' ' || e.key === 'Spacebar') {
    // preventDefault stops page scroll on Space
    e.preventDefault();
    fn();
  }
}

export function TableCardStack<R>({
  columns,
  rows,
  rowKey,
  onRowClick,
  emptyState,
  className,
}: TableCardStackProps<R>) {
  if (rows.length === 0 && emptyState) {
    return (
      <div className={className} role="status">
        {emptyState}
      </div>
    );
  }

  const mobileCols = columns.filter((c) => c.mobileVisible !== false);
  const titleCol = mobileCols.find((c) => c.mobileEmphasis === 'title');
  const subtitleCol = mobileCols.find((c) => c.mobileEmphasis === 'subtitle');
  const bodyCols = mobileCols.filter(
    (c) => c !== titleCol && c !== subtitleCol,
  );

  return (
    <div className={className}>
      {/* Desktop table */}
      <div className="hidden md:block overflow-x-auto rounded-xl border border-cream-400 bg-white shadow-soft">
        <table className="min-w-full text-sm text-ink-700">
          <thead className="sticky top-0 z-[1] bg-cream-100 text-ink-600 text-xs uppercase tracking-eyebrow">
            <tr>
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  aria-sort={ariaSortFor(col)}
                  className={cn('px-4 py-2.5 text-left font-medium border-b border-cream-300', col.className)}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={rowKey(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={
                  onRowClick
                    ? (e) => handleActivateKey(e, () => onRowClick(row))
                    : undefined
                }
                role={onRowClick ? 'button' : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                className={cn(
                  'border-b border-cream-200 last:border-b-0 transition-colors',
                  onRowClick && 'cursor-pointer hover:bg-cream-50',
                  onRowClick &&
                    'focus-visible:outline-none focus-visible:shadow-ringClaude',
                )}
              >
                {columns.map((col) => (
                  <td key={col.key} className={cn('px-4 py-2.5 align-middle', col.className)}>
                    {readCell(col, row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile card stack */}
      <div className="md:hidden flex flex-col gap-3">
        {rows.map((row) => (
          <div
            key={rowKey(row)}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
            onKeyDown={
              onRowClick
                ? (e) => handleActivateKey(e, () => onRowClick(row))
                : undefined
            }
            role={onRowClick ? 'button' : undefined}
            tabIndex={onRowClick ? 0 : undefined}
            className={cn(
              'min-h-[44px] rounded-2xl border border-ink-100 bg-white p-4 shadow-sm space-y-2',
              onRowClick && 'cursor-pointer active:bg-cream-50 hover:border-claude-300',
              'focus-visible:outline-none focus-visible:shadow-ringClaude',
            )}
          >
            {titleCol && (
              <div className="font-serif text-base text-ink-900 leading-tight">
                {readCell(titleCol, row)}
              </div>
            )}
            {subtitleCol && (
              <div className="text-xs text-ink-500">{readCell(subtitleCol, row)}</div>
            )}
            {bodyCols.length > 0 && (
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 text-xs">
                {bodyCols.map((col) => (
                  <React.Fragment key={col.key}>
                    <dt className="text-ink-400 truncate">{col.label}</dt>
                    <dd className="text-ink-700 text-right truncate">{readCell(col, row)}</dd>
                  </React.Fragment>
                ))}
              </dl>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
