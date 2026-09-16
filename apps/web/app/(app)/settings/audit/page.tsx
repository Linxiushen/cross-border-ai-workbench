'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface AuditEntry {
  id: string;
  action: string;
  status: number;
  resource?: string;
  ip?: string;
  createdAt: string;
  metadata?: { duration_ms?: number; error?: string };
}

export default function AuditPage() {
  const [items, setItems] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.listAudit().then((r) => setItems(r.items as any)).finally(() => setLoading(false));
  }, []);

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-5xl mx-auto">
      <div className="mb-10">
        <h1 className="font-serif text-3xl text-ink-900">审计日志</h1>
        <p className="text-ink-500 mt-2">本租户所有写操作的不可篡改记录（保留 90 天）</p>
      </div>

      <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-cream-100 border-b border-cream-300">
            <tr className="text-ink-500">
              <th className="text-left px-4 py-3 font-medium">时间</th>
              <th className="text-left px-4 py-3 font-medium">操作</th>
              <th className="text-right px-4 py-3 font-medium">状态</th>
              <th className="text-right px-4 py-3 font-medium">耗时</th>
              <th className="text-left px-4 py-3 font-medium">IP</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-ink-400">加载中…</td></tr>
            )}
            {!loading && items.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-ink-400">还没有审计记录</td></tr>
            )}
            {items.map((e) => (
              <tr key={e.id} className="border-b border-cream-200 hover:bg-cream-50">
                <td className="px-4 py-2.5 text-ink-600 whitespace-nowrap text-xs font-mono">
                  {new Date(e.createdAt).toLocaleString('zh-CN')}
                </td>
                <td className="px-4 py-2.5 text-ink-800 font-mono text-xs">{e.action}</td>
                <td className="px-4 py-2.5 text-right">
                  <span className={`text-xs font-medium ${
                    e.status < 300 ? 'text-emerald-700'
                    : e.status < 500 ? 'text-amber-700'
                    : 'text-claude-700'
                  }`}>
                    {e.status}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right text-ink-500 text-xs">
                  {e.metadata?.duration_ms ? `${e.metadata.duration_ms}ms` : '—'}
                </td>
                <td className="px-4 py-2.5 text-ink-400 text-xs">{e.ip ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
