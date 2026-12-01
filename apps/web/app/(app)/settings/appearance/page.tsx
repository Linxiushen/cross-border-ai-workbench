'use client';

import Link from 'next/link';
import { ArrowRight, Check, Monitor, Palette } from 'lucide-react';
import { ThemePicker } from '@/components/theme-picker';
import { PageContainer, PageHeader } from '@/components/ui/primitives';

export default function AppearancePage() {
  return (
    <PageContainer width="content">
      <PageHeader
        eyebrow="MAKE IT YOUR WORKSPACE"
        title="外观与主题"
        subtitle="给长时间的思考与创作，选择一套舒适的光线和材质。"
        actions={<span className="inline-flex items-center gap-1.5 rounded-full bg-cream-100 px-3 py-2 text-xs text-ink-500"><Check size={13} aria-hidden />选择即生效</span>}
      />

      <section aria-labelledby="theme-section-title" className="mx-auto max-w-4xl">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id="theme-section-title" className="flex items-center gap-2 text-sm font-semibold text-ink-800"><Palette size={16} strokeWidth={1.7} aria-hidden />工作空间主题</h2>
          <span className="text-xs text-ink-500">两套浅色 · 两套深色</span>
        </div>
        <ThemePicker />
      </section>

      <section className="mx-auto mt-8 max-w-4xl border-t border-cream-300 pt-5" aria-label="外观设置说明">
        <div className="flex items-start gap-3 text-xs leading-6 text-ink-500">
          <Monitor size={16} className="mt-1 shrink-0" strokeWidth={1.6} aria-hidden />
          <div>
            <p>偏好记在当前浏览器；切换主题会同步更新工作台、对话和设置页面。</p>
            <p className="mt-1">GenScape 等外部应用保留各自的外观设置，主题不会联动。团队 Logo 和品牌色可前往<Link href="/settings/branding" className="ml-1 inline-flex items-center gap-1 font-medium text-ink-700 underline decoration-ink-300 underline-offset-4 hover:text-ink-900">品牌定制<ArrowRight size={11} aria-hidden /></Link>。</p>
          </div>
        </div>
      </section>
    </PageContainer>
  );
}
