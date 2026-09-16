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
  // primary 走品牌橙;hover 轻微 lift + 加深一档,active 时回压。看着像物理按键。
  primary:
    'bg-claude-orange text-white shadow-soft hover:bg-claude-600 hover:shadow-lift hover:-translate-y-[1px] active:translate-y-0 active:shadow-soft disabled:bg-claude-200 disabled:shadow-none disabled:hover:translate-y-0',
  secondary:
    'bg-white border border-cream-400 text-ink-700 hover:border-ink-400 hover:bg-cream-50 hover:shadow-soft active:bg-cream-100 disabled:opacity-50',
  ghost:
    'text-ink-600 hover:bg-cream-200/70 hover:text-ink-900 active:bg-cream-300/60 disabled:opacity-50',
  danger:
    'bg-red-600 text-white shadow-soft hover:bg-red-700 hover:-translate-y-[1px] active:translate-y-0 disabled:bg-red-300',
};
const BTN_SIZE: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-xs',
  md: 'px-4 py-2 text-sm',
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
        // 关键加:transition-all + focus-visible 橙色环 + disabled 取消所有 hover 效果
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 will-change-transform',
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
        'bg-white border border-cream-400 rounded-xl shadow-soft',
        // 可点击/可悬停的卡片(列表项/选项卡)挂 interactive,自动获得 hover 抬升 + 边色变橙
        interactive &&
          'transition-all duration-200 hover:border-claude-300 hover:shadow-lift hover:-translate-y-[1px] cursor-pointer',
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
          'w-full px-3.5 py-2.5 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-900 placeholder-ink-400',
          // 聚焦:bg 翻白 + 边变橙 + 加 ring(橙色 18% 透明环),错开浏览器默认蓝框
          'focus:outline-none focus:border-claude-500 focus:bg-white focus:shadow-ringClaude transition-all duration-150',
          className,
        )}
      />
    );
  },
);

export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-xs font-medium text-ink-600">{label}</label>
      {children}
      {hint && <p className="text-[11px] text-ink-400">{hint}</p>}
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
    <div className="flex flex-col items-center justify-center text-center py-16 px-6">
      <div className="text-4xl mb-3 opacity-80">{icon}</div>
      <div className="text-sm font-medium text-ink-700">{title}</div>
      {hint && <div className="text-xs text-ink-400 mt-1 max-w-sm">{hint}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// ─── Skeleton —— 闪光条而不是单纯脉动,更"加载中"的体感 ───
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('relative overflow-hidden rounded-md bg-cream-300/60 shimmer-fx', className)} />;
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
        'mx-auto w-full min-w-0 px-4 py-8 sm:px-6 lg:px-10 lg:py-12',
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
    <span className="inline-flex items-center gap-2 text-[11px] uppercase tracking-eyebrow text-ink-500">
      <span className="w-1.5 h-1.5 bg-claude-orange rounded-full" />
      {children}
      <span className="w-1.5 h-1.5 bg-claude-orange rounded-full" />
    </span>
  );
}

// ─── PageHeader —— 每个内容页的标配头部 ───
/**
 * 用法:
 *   <PageHeader eyebrow="Workspace" title="工作流" subtitle="把流程编排成可运行 DAG" actions={<Button>新建</Button>} />
 * 设计:
 *   - eyebrow 小标签(uppercase + tracking)给章节定位
 *   - 衬线大标题 + 标题后小橙点(品牌签名)
 *   - 副标题 ink-500,留白节奏 mt-2
 *   - 右侧 actions 槽位放主按钮/筛选
 *   - 整体 fade-up 进场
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
        'mb-8 flex flex-col items-start gap-4 animate-fade-up sm:mb-10 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && (
          <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium mb-3 inline-flex items-center gap-2">
            <span className="w-1 h-1 bg-claude-orange rounded-full" />
            {eyebrow}
          </div>
        )}
        <h1 className="font-serif text-3xl md:text-4xl text-ink-900 tracking-tightish">
          {title}
          <span className="text-claude-orange">.</span>
        </h1>
        {subtitle && <p className="mt-2 text-ink-500 text-sm md:text-base max-w-2xl">{subtitle}</p>}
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
        'mb-4 flex flex-col items-start gap-3 sm:flex-row sm:items-baseline sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="font-serif text-xl text-ink-900">{title}</h2>
        {hint && <p className="text-xs text-ink-400 mt-0.5">{hint}</p>}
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
    <span className={cn('inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium', tones[tone], className)}>
      {children}
    </span>
  );
}
