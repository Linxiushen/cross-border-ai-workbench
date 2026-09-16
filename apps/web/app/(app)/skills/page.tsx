'use client';

/**
 * Skills 库 —— 可复用技能目录（含预留位）。点开某个技能进入详情可运行。
 * 现在是 20 个预留槽位；填充真实技能后会显示为「可用」并可运行。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api, type SkillSummary } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { Card, PageHeader, LoadingRow } from '@/components/ui/primitives';

export default function SkillsPage() {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSkills(await api.skillsList());
    } catch (e: any) {
      toast.error(`加载失败: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, { category: string; icon: string; items: SkillSummary[] }>();
    for (const s of skills) {
      if (!m.has(s.categoryKey)) m.set(s.categoryKey, { category: s.category, icon: s.icon, items: [] });
      m.get(s.categoryKey)!.items.push(s);
    }
    return Array.from(m.values());
  }, [skills]);

  const activeCount = skills.filter((s) => s.status === 'active').length;

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8">
      <PageHeader
        eyebrow="Automation"
        title="技能库"
        subtitle={`可复用的 AI 技能集合。共 ${skills.length} 个，其中 ${activeCount} 个可用、${skills.length - activeCount} 个预留位（待配置）。`}
      />

      {loading ? (
        <Card className="p-6"><LoadingRow label="加载技能…" /></Card>
      ) : (
        <div className="space-y-8">
          {groups.map((g) => (
            <div key={g.category}>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-lg" aria-hidden>{g.icon}</span>
                <h2 className="font-serif text-lg text-ink-900">{g.category}</h2>
                <span className="text-xs text-ink-400">{g.items.length}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {g.items.map((s) => {
                  const reserved = s.status === 'reserved';
                  return (
                    <Link key={s.key} href={`/skills/${s.key}`} className="block">
                      <Card interactive className={`p-4 h-full relative ${reserved ? 'opacity-70' : ''}`}>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-2xl" aria-hidden>{s.icon}</span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full border font-medium ${
                              reserved
                                ? 'bg-cream-200 text-ink-500 border-cream-400'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            }`}
                          >
                            {reserved ? '预留' : '可用'}
                          </span>
                        </div>
                        <div className="mt-2 font-medium text-ink-900 text-sm truncate">{s.name}</div>
                        <div className="text-xs text-ink-400 mt-1 line-clamp-2">{s.description}</div>
                        {s.hasTools && <div className="mt-2 text-[10px] text-claude-600">🛠 可调用工具</div>}
                      </Card>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
