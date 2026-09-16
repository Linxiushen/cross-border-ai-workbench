'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface QuotaStatus {
  plan: string;
  daily: { spent: number; cap: number; remaining: number };
  monthly: { spent: number; cap: number; remaining: number };
}

const PLAN_LABEL: Record<string, string> = {
  free: '免费版', basic: '基础版', pro: '高级版',
  team_std: '团队标准', team_high: '团队高级', team_flag: '团队旗舰', enterprise: '企业版',
};

function Bar({ spent, cap }: { spent: number; cap: number }) {
  const pct = Math.min(100, (spent / cap) * 100);
  const color = pct > 90 ? 'bg-claude-500' : pct > 70 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="w-full bg-cream-200 rounded-full h-2 overflow-hidden">
      <div className={`h-full transition-all ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export default function QuotaPage() {
  const [q, setQ] = useState<QuotaStatus | null>(null);
  useEffect(() => { api.getQuota().then(setQ as any); }, []);

  if (!q) return <main className="px-10 py-12 text-ink-400">加载中…</main>;

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-3xl mx-auto">
      <div className="mb-10">
        <h1 className="font-serif text-3xl text-ink-900">配额与用量</h1>
        <p className="text-ink-500 mt-2">
          当前套餐：<span className="font-medium text-ink-800">{PLAN_LABEL[q.plan] ?? q.plan}</span>
        </p>
      </div>

      <div className="space-y-6">
        <div className="bg-white border border-cream-400 rounded-2xl p-6">
          <div className="flex items-baseline justify-between mb-3">
            <div className="font-serif text-lg">今日用量</div>
            <div className="text-sm text-ink-500">{q.daily.spent.toLocaleString()} / {q.daily.cap.toLocaleString()} 积分</div>
          </div>
          <Bar spent={q.daily.spent} cap={q.daily.cap} />
          <div className="mt-2 text-xs text-ink-400">剩余 {q.daily.remaining.toLocaleString()} · 0:00 UTC 重置</div>
        </div>

        <div className="bg-white border border-cream-400 rounded-2xl p-6">
          <div className="flex items-baseline justify-between mb-3">
            <div className="font-serif text-lg">本月用量</div>
            <div className="text-sm text-ink-500">{q.monthly.spent.toLocaleString()} / {q.monthly.cap.toLocaleString()} 积分</div>
          </div>
          <Bar spent={q.monthly.spent} cap={q.monthly.cap} />
          <div className="mt-2 text-xs text-ink-400">剩余 {q.monthly.remaining.toLocaleString()}</div>
        </div>

        <div className="bg-cream-100 border border-cream-400 rounded-2xl p-5 text-sm text-ink-600">
          <div className="font-medium text-ink-800 mb-2">配额规则</div>
          <ul className="space-y-1 text-xs text-ink-500 list-disc list-inside">
            <li>每个图像/视频/Agent 调用都会扣减积分</li>
            <li>超过当日上限会拒绝新任务，第二天 UTC 0:00 自动重置</li>
            <li>需要更高配额请升级套餐 / 联系商务</li>
          </ul>
        </div>
      </div>
    </main>
  );
}
