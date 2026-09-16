import type { WorkflowDefinition } from '../types';

/**
 * Production-grade template blueprint exposed by the registry.
 *
 * 模板既给 UI gallery 渲染卡片(name/icon/highlights),也给后端 clone-to-workflow 复制 definition。
 * inputsForm 让 UI 在 Run / Create 弹窗里直接生成表单,无需手写 schema。
 */

export type TemplateCategory =
  | 'listing'
  | 'ppc'
  | 'voc'
  | 'inventory'
  | 'opportunity'
  | 'profit'
  | 'compliance'
  | 'onboarding';

export type TemplateDifficulty = 'beginner' | 'intermediate' | 'advanced';

export interface TemplateInputField {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'select' | 'multiselect' | 'textarea';
  required?: boolean;
  placeholder?: string;
  options?: string[];
  default?: string | number | boolean;
  help?: string;
}

export interface TemplateBlueprint {
  /** 稳定 slug,UI 路由 + 内部 lookup 用 */
  key: string;
  name: string;
  category: TemplateCategory;
  shortDescription: string;
  longDescription: string;
  /** 一次完整运行的预计时长(秒) — UI 估算 */
  estimatedDurationSec: number;
  difficulty: TemplateDifficulty;
  tags: string[];
  /** lucide icon name(前端按 icon 字段渲染) */
  icon: string;
  /** 3-5 条卖点,gallery 卡片下展示 */
  highlights: string[];
  /** Run 弹窗自动生成表单字段 */
  inputsForm: TemplateInputField[];
  /** 真正的 DAG 定义,clone 时整体复制到 WorkflowVersion.definition */
  definition: WorkflowDefinition;
}
