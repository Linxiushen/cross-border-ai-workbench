'use client';

/**
 * ReportExporter — small ghost button + dropdown that downloads the
 * current assistant message as Markdown / Plain text / Word / PDF / CSV.
 *
 * Visibility is gated by the parent (only when the message is "meaningful"
 * — >200 chars, contains a heading, or contains a markdown table), so this
 * component just renders whenever it's mounted and bails per-format if the
 * format isn't applicable (CSV requires a table).
 *
 * Heavy exporters (docx, html2pdf.js) are dynamic-imported inside the click
 * handler so they don't bloat the main chat bundle.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, FileType2, FileCode2, FileSpreadsheet, FileDown, Check, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { hasMarkdownTable } from '@/lib/exporters/csv';

interface ReportExporterProps {
  text: string;
  /** When true, render with mobile-friendly tap targets. */
  className?: string;
}

type Format = 'md' | 'txt' | 'docx' | 'pdf' | 'csv';

interface FormatOption {
  key: Format;
  label: string;
  hint: string;
  icon: LucideIcon;
}

const FORMATS: FormatOption[] = [
  { key: 'md', label: 'Markdown', hint: '.md · 原始格式', icon: FileCode2 },
  { key: 'txt', label: 'Plain text', hint: '.txt · 纯文字', icon: FileText },
  { key: 'docx', label: 'Word', hint: '.docx · 含格式', icon: FileType2 },
  { key: 'pdf', label: 'PDF', hint: '.pdf · 可分享', icon: FileDown },
  { key: 'csv', label: 'CSV (首张表)', hint: '.csv · 第一张表格', icon: FileSpreadsheet },
];

// 一次性"已自动刷新"标记 —— 防止旧 chunk 404 时反复自动刷新成死循环。
const RELOAD_KEY = 'neptune.exporter.reloaded';

export function ReportExporter({ text, className }: ReportExporterProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Format | null>(null);
  const [justDone, setJustDone] = useState<Format | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const csvAvailable = useMemo(() => hasMarkdownTable(text), [text]);

  // Click-outside closes the dropdown — mirrors the MemorySuggestionToast pattern.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const run = useCallback(
    async (fmt: Format) => {
      if (busy) return;
      setBusy(fmt);
      try {
        switch (fmt) {
          case 'md': {
            const { exportMarkdown } = await import('@/lib/exporters/markdown');
            await exportMarkdown(text);
            break;
          }
          case 'txt': {
            const { exportText } = await import('@/lib/exporters/text');
            await exportText(text);
            break;
          }
          case 'docx': {
            const { exportDocx } = await import('@/lib/exporters/docx');
            await exportDocx(text);
            break;
          }
          case 'pdf': {
            const { exportPdf } = await import('@/lib/exporters/pdf');
            await exportPdf(text);
            break;
          }
          case 'csv': {
            const { exportCsv } = await import('@/lib/exporters/csv');
            await exportCsv(text);
            break;
          }
        }
        setJustDone(fmt);
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(RELOAD_KEY); // 成功一次 → 解除"已刷新"锁
        window.setTimeout(() => setJustDone((d) => (d === fmt ? null : d)), 1200);
        // Close after a beat so user sees the checkmark.
        window.setTimeout(() => setOpen(false), 280);
      } catch (err) {
        const e = err as { name?: string; message?: string };
        // 部署后 chunk 哈希会变 → 停留在旧页面的用户动态 import 旧 chunk 会 404，表现为
        // ChunkLoadError / 通用 'Failed to fetch' (TypeError) / 模块脚本加载失败。这类一律视为
        // "页面版本过旧"，自动强刷一次拿新版（旧逻辑只认 'failed to fetch dynamically imported'
        // 这一种措辞，通用的 'Failed to fetch' 漏网 → 被当成普通网络错，弹出误导的"网络连接失败"）。
        const isStaleChunk =
          e?.name === 'ChunkLoadError' ||
          e?.name === 'TypeError' ||
          /loading chunk|chunkloaderror|failed to fetch|dynamically imported|module script|importing a module|networkerror|err_(network|aborted|connection)/i.test(
            e?.message ?? '',
          );
        if (isStaleChunk && typeof sessionStorage !== 'undefined' && !sessionStorage.getItem(RELOAD_KEY)) {
          sessionStorage.setItem(RELOAD_KEY, '1'); // 只自动刷新一次，避免死循环
          toast.error('页面版本过旧，正在刷新以加载最新导出组件…');
          window.setTimeout(() => window.location.reload(), 1200);
        } else if (isStaleChunk) {
          toast.error('导出组件加载失败，请手动强制刷新页面（Ctrl+Shift+R）后重试。');
        } else {
          toast.error('导出失败: ' + friendlyError(err));
        }
      } finally {
        setBusy(null);
      }
    },
    [text, busy],
  );

  return (
    <div ref={wrapRef} className={cn('relative inline-block', className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="导出这条消息"
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn(
          'inline-flex items-center gap-1 bg-white border border-cream-400 rounded-full px-2.5 py-1 text-[11px] text-ink-600',
          'hover:text-claude-orange hover:border-claude-orange shadow-soft transition-colors',
          'focus-visible:outline-none focus-visible:shadow-ringClaude',
        )}
      >
        <Download size={12} />
        <span>导出</span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="导出格式"
          className={cn(
            'absolute right-0 z-40 mt-1.5 w-60 origin-top-right',
            'bg-white border border-cream-400 rounded-xl shadow-lift p-1.5',
            'animate-in fade-in slide-in-from-top-1 duration-150',
          )}
          // Stop bubble so the message-bubble hover group doesn't lose focus.
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="px-2.5 pt-1.5 pb-1 text-[10px] uppercase tracking-[0.16em] text-ink-400 font-medium">
            导出为
          </div>
          <ul className="space-y-0.5">
            {FORMATS.map((opt) => {
              const disabled = opt.key === 'csv' && !csvAvailable;
              const isBusy = busy === opt.key;
              const isDone = justDone === opt.key;
              const Icon = opt.icon;
              return (
                <li key={opt.key}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={disabled || isBusy}
                    onClick={() => run(opt.key)}
                    className={cn(
                      'w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                      disabled
                        ? 'opacity-40 cursor-not-allowed'
                        : 'hover:bg-cream-100 active:bg-cream-200',
                      'focus-visible:outline-none focus-visible:bg-cream-100',
                    )}
                    title={disabled ? '本消息未检测到表格' : undefined}
                  >
                    <span
                      className={cn(
                        'shrink-0 w-7 h-7 rounded-md flex items-center justify-center',
                        isDone
                          ? 'bg-emerald-50 text-emerald-600'
                          : 'bg-cream-100 text-claude-orange',
                      )}
                    >
                      {isBusy ? (
                        <svg className="animate-spin" width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
                          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
                          <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                        </svg>
                      ) : isDone ? (
                        <Check size={14} />
                      ) : (
                        <Icon size={14} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-ink-900 leading-tight">{opt.label}</span>
                      <span className="block text-[10.5px] text-ink-400 font-mono leading-tight mt-0.5">
                        {opt.hint}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Heuristic: should we offer an export button for this message?
 *
 * Yes when the message is "meaningful" — long enough to be worth saving,
 * contains a structural marker (heading or table), or contains a code block.
 */
export function shouldShowExporter(text: string): boolean {
  if (!text) return false;
  if (text.length > 200) return true;
  if (/^#{1,6}\s/m.test(text)) return true;
  if (/^\|.+\|/m.test(text)) return true;
  if (/```/.test(text)) return true;
  return false;
}
