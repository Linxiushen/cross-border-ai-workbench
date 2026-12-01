'use client';

import React from 'react';
import { cn } from '@/lib/cn';

/**
 * 共享 UI 基础组件 —— 统一按钮/卡片/输入/加载/空状态,告别每页手搓 className。
 * 全部基于设计 token（cream / ink / claude / shadow-soft / font-serif）。
 */

// ─── Button ───
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md';

const BTN_VARIANT: Record<ButtonVariant, string> = {
  primary:
    'material-button border border-ink-900 bg-ink-900 text-white hover:border-ink-800 hover:bg-ink-800 disabled:border-ink-300 disabled:bg-ink-300',
  secondary:
    'border border-white bg-white text-ink-700 shadow-soft hover:border-cream-300 hover:bg-cream-100 active:bg-cream-200 disabled:opacity-50',
  ghost:
    'text-ink-600 hover:bg-cream-200/70 hover:text-ink-900 active:bg-cream-300/60 disabled:opacity-50',
  danger:
    'border border-red-600 bg-red-600 text-white hover:border-red-700 hover:bg-red-700 disabled:border-red-300 disabled:bg-red-300',
};
const BTN_SIZE: Record<ButtonSize, string> = {
  sm: 'h-9 px-4 text-xs',
  md: 'h-10 px-5 text-sm',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  className,
  children,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}) {
  return (
    <button
      {...props}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-full font-medium active:scale-[0.98]',
        'transition-[background-color,border-color,color,box-shadow,transform] duration-150',
        'focus-visible:outline-none focus-visible:shadow-ringClaude',
        'disabled:cursor-not-allowed',
        BTN_VARIANT[variant],
        BTN_SIZE[size],
        className,
      )}
    >
      {loading && <Spinner size={size === 'sm' ? 12 : 14} className="text-current" />}
      {children}
    </button>
  );
}

// ─── Card ───
export function Card({
  className,
  children,
  interactive,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      {...props}
      className={cn(
        'material-card rounded-xl border border-white/80 bg-white',
        interactive &&
          'cursor-pointer transition-[background-color,box-shadow] duration-150 hover:shadow-lift',
        className,
      )}
    >
      {children}
    </div>
  );
}

// ─── Input + Field ───
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        {...props}
        className={cn(
          'material-input h-11 w-full rounded-[14px] border border-cream-300/70 bg-cream-100 px-3.5 text-sm text-ink-900 placeholder-ink-400 shadow-inset',
          'transition-[background-color,border-color,box-shadow] duration-150',
          'focus:border-claude-300 focus:bg-white focus:outline-none focus:shadow-ringClaude',
          'disabled:cursor-not-allowed disabled:bg-cream-200 disabled:text-ink-400',
          className,
        )}
      />
    );
  },
);

type FieldControlProps = {
  id?: string;
  'aria-describedby'?: string;
};

export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: React.ReactNode }) {
  const generatedId = React.useId();
  const child = React.Children.count(children) === 1 && React.isValidElement<FieldControlProps>(children)
    ? children
    : null;
  const controlId = htmlFor ?? child?.props.id ?? generatedId;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const describedBy = [child?.props['aria-describedby'], hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      <label htmlFor={child ? controlId : htmlFor} className="block text-xs font-medium text-ink-600">{label}</label>
      {child
        ? React.cloneElement(child, { id: controlId, 'aria-describedby': describedBy })
        : children}
      {hint && <p id={hintId} className="text-[11px] text-ink-400">{hint}</p>}
    </div>
  );
}

// ─── Spinner ───
export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={cn('animate-spin', className)}
      width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden role="presentation"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-20" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function LoadingRow({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-8 justify-center text-sm text-ink-400">
      <Spinner size={16} /> {label}
    </div>
  );
}

// ─── EmptyState ───
export function EmptyState({
  icon = '📭',
  title,
  hint,
  action,
}: {
  icon?: string;
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-3 text-2xl opacity-70">{icon}</div>
      <div className="text-sm font-medium text-ink-700">{title}</div>
      {hint && <div className="text-xs text-ink-400 mt-1 max-w-sm">{hint}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// ─── Skeleton —— 闪光条而不是单纯脉动,更"加载中"的体感 ───
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('shimmer-fx relative overflow-hidden rounded bg-cream-300/60', className)} />;
}

// ─── PageContainer —— 页面宽度与响应式留白的统一入口 ───
type PageContainerWidth = 'narrow' | 'content' | 'default' | 'wide' | 'canvas' | 'fluid';

const PAGE_CONTAINER_WIDTH: Record<PageContainerWidth, string> = {
  narrow: 'max-w-3xl',
  content: 'max-w-5xl',
  default: 'max-w-6xl',
  wide: 'max-w-7xl',
  canvas: 'max-w-[1600px]',
  fluid: 'max-w-none',
};

export function PageContainer({
  as: Component = 'main',
  width = 'default',
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement> & {
  as?: 'main' | 'div' | 'section';
  width?: PageContainerWidth;
}) {
  return (
    <Component
      {...props}
      className={cn(
        'page-container mx-auto w-full min-w-0 px-4 py-6 sm:px-7 sm:py-7 xl:px-9 xl:py-8',
        PAGE_CONTAINER_WIDTH[width],
        className,
      )}
    >
      {children}
    </Component>
  );
}

// ─── 章节眉头 / Eyebrow —— 落地与营销页用,印刷感小标签 ───
export function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-500">
      <span className="h-1.5 w-1.5 rounded-full bg-claude-400" aria-hidden />
      {children}
    </span>
  );
}

// ─── PageHeader —— 每个内容页的标配头部 ───
/**
 * 用法:
 *   <PageHeader eyebrow="Workspace" title="工作流" subtitle="把流程编排成可运行 DAG" actions={<Button>新建</Button>} />
 * 设计:
 *   - eyebrow 用细品牌色竖线标记页面归属
 *   - 20–24px 无衬线标题保持工作台密度
 *   - 副标题使用 ink-500,与标题紧密成组
 *   - 右侧 actions 槽位放主按钮或筛选
 */
export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
  className,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'page-heading mb-7 flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && (
          <div className="mb-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-500">
            <span className="h-1.5 w-1.5 rounded-full bg-claude-400" aria-hidden />
            {eyebrow}
          </div>
        )}
        <h1 className="font-sans text-2xl font-semibold tracking-tight text-ink-900 sm:text-[28px] sm:leading-9">
          {title}
        </h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm leading-5 text-ink-500">{subtitle}</p>}
      </div>
      {actions && (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:shrink-0 sm:justify-end">
          {actions}
        </div>
      )}
    </div>
  );
}

// ─── SectionTitle —— 卡片组/表格上方的小章节标题 ───
export function SectionTitle({
  title,
  hint,
  actions,
  className,
}: {
  title: React.ReactNode;
  hint?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mb-3 flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="font-sans text-sm font-semibold text-ink-900">{title}</h2>
        {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
      </div>
      {actions && (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
          {actions}
        </div>
      )}
    </div>
  );
}

// ─── 小标签 / Chip —— 状态/分类用 ───
export function Chip({
  children,
  tone = 'neutral',
  className,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'orange' | 'success' | 'warn' | 'danger';
  className?: string;
}) {
  const tones: Record<string, string> = {
    neutral: 'bg-cream-200 text-ink-600 border-cream-400',
    orange:  'bg-claude-50 text-claude-700 border-claude-200',
    success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    warn:    'bg-amber-50 text-amber-700 border-amber-200',
    danger:  'bg-red-50 text-red-700 border-red-200',
  };
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border border-white/70 px-2.5 py-1 text-[11px] font-medium', tones[tone], className)}>
      {children}
    </span>
  );
}
