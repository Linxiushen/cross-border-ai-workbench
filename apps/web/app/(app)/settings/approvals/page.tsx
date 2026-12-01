'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type Policy = {
  id: string;
  target: string;
  threshold?: any;
  requireApproval: boolean;
  enabled: boolean;
};

const TARGETS = [
  { key: 'publish_listing', label: '发布 listing', desc: 'Agent 自动把 listing 草稿发布到 Amazon/Shopify' },
  { key: 'send_email', label: '发送邮件', desc: 'Agent 代表用户发送对外邮件 (含 marketing)' },
  { key: 'spend_over_usd', label: '单次花费 > 阈值', desc: '单次任务预估 cost 超过设定 USD' },
  { key: 'delete_data', label: '删除数据', desc: 'Agent 删除 listing / scan / asset 等' },
];

export default function ApprovalSettingsPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [policies, setPolicies] = useState<Policy[] | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`${API_BASE}/api/v1/approvals/policies`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    if (r.ok) {
      const j = await r.json();
      setPolicies(Array.isArray(j) ? j : j.items ?? []);
    } else {
      setPolicies([]);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const toggle = async (target: string, requireApproval: boolean) => {
    const existing = policies?.find((p) => p.target === target);
    const r = await fetch(`${API_BASE}/api/v1/approvals/policies`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${getToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ target, requireApproval, enabled: true, threshold: existing?.threshold }),
    });
    if (r.ok) {
      toast.success('已保存');
      load();
    } else {
      toast.error('保存失败');
    }
  };

  const policyFor = (target: string) => policies?.find((p) => p.target === target);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-4xl mx-auto">
      <div className="mb-8">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
          SETTINGS · APPROVAL POLICIES
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">审批策略</h1>
        <p className="text-sm text-ink-500 mt-2">
          决定 Agent 在做哪些破坏性操作前需要人工批准。命中策略的请求会进入<a className="underline text-claude-orange ml-1" href="/admin/approvals">审批中心</a>等待管理员处理。
        </p>
      </div>

      <section className="space-y-3">
        {TARGETS.map((t) => {
          const p = policyFor(t.key);
          const on = p?.requireApproval ?? false;
          return (
            <div
              key={t.key}
              className="bg-white border border-cream-400 rounded-xl p-4 flex items-center justify-between gap-4"
            >
              <div className="min-w-0">
                <div className="font-medium text-ink-900">{t.label}</div>
                <div className="text-xs text-ink-500 mt-0.5">{t.desc}</div>
                <code className="text-[10px] text-ink-400 mt-1 block font-mono">target: {t.key}</code>
              </div>
              <button
                onClick={() => toggle(t.key, !on)}
                aria-pressed={on}
                className={`shrink-0 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  on
                    ? 'bg-claude-orange text-white hover:bg-claude-600'
                    : 'bg-white border border-cream-400 text-ink-500 hover:bg-cream-50'
                }`}
              >
                {on ? '需要审批' : '自动放行'}
              </button>
            </div>
          );
        })}
      </section>
    </main>
  );
}
