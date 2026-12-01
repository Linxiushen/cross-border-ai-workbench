'use client';

import { Suspense, useEffect, useState } from 'react';
import { getToken } from '@/lib/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type Session = {
  id: string;
  externalAgentName?: string | null;
  status: string;
  startedAt: string;
  lastMessageAt?: string | null;
};

export default function A2aPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [card, setCard] = useState<any | null>(null);
  const [sessions, setSessions] = useState<Session[] | null>(null);

  useEffect(() => {
    (async () => {
      // same-origin (relative) fetches: proxied by Caddy + carry the token cleanly.
      const [r1, r2] = await Promise.allSettled([
        fetch(`/api/v1/.well-known/agent.json`),
        fetch(`/api/v1/a2a/sessions/recent`, {
          headers: { Authorization: `Bearer ${getToken()}` },
        }),
      ]);
      if (r1.status === 'fulfilled' && r1.value.ok) setCard(await r1.value.json());
      if (r2.status === 'fulfilled' && r2.value.ok) {
        const j = await r2.value.json();
        setSessions(Array.isArray(j) ? j : j.items ?? []);
      } else {
        setSessions([]);
      }
    })();
  }, []);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      <div className="mb-8">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
          A2A · AGENT-TO-AGENT
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">A2A 协议端点</h1>
        <p className="text-sm text-ink-500 mt-2 max-w-2xl">
          实现 Google A2A 协议,任何 A2A 客户端通过 <code className="text-[11px] bg-cream-100 px-1 rounded">/.well-known/agent.json</code> 自动发现并接入 Neptune Agent。需要 PAT 授权。
        </p>
      </div>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
        <div className="bg-white border border-cream-400 rounded-2xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="font-serif text-lg text-ink-900">Agent Card</h2>
            <a
              href={`${API_BASE}/api/v1/.well-known/agent.json`}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-claude-orange hover:underline"
            >
              查看原始 JSON ↗
            </a>
          </div>
          {card ? (
            <pre className="text-[11px] font-mono bg-ink-50 text-ink-700 p-3 rounded overflow-x-auto max-h-80 whitespace-pre-wrap">
{JSON.stringify(card, null, 2)}
            </pre>
          ) : (
            <div className="text-sm text-ink-400">加载中…</div>
          )}
        </div>
        <div className="bg-white border border-cream-400 rounded-2xl p-5">
          <h2 className="font-serif text-lg text-ink-900 mb-3">主要端点</h2>
          <div className="space-y-3 text-sm">
            <Row label="Discovery (public)" value="/api/v1/.well-known/agent.json" />
            <Row label="Send Message" value="POST /api/v1/a2a/messages" />
            <Row label="Get Session" value="GET /api/v1/a2a/sessions/:id" />
            <Row label="Stream" value="SSE /api/v1/a2a/sessions/:id/stream" />
            <Row label="Cancel" value="POST /api/v1/a2a/sessions/:id/cancel" />
          </div>
        </div>
      </section>

      <section className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-cream-200">
          <h2 className="font-serif text-lg text-ink-900">最近会话</h2>
          <div className="text-xs text-ink-500 mt-0.5">外部 A2A 客户端发起的会话</div>
        </div>
        {sessions === null ? (
          <div className="p-8 text-center text-sm text-ink-400">加载中…</div>
        ) : sessions.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-cream-100 text-ink-500">
                <tr>
                  <th scope="col" className="text-left px-4 py-2 font-medium">外部 agent</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">状态</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">开始</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">最新消息</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id} className="border-t border-cream-200">
                    <td className="px-4 py-2">{s.externalAgentName ?? '—'}</td>
                    <td className="px-4 py-2">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-cream-200 text-ink-600">{s.status}</span>
                    </td>
                    <td className="px-4 py-2 text-ink-500 text-[11px]">{new Date(s.startedAt).toLocaleString()}</td>
                    <td className="px-4 py-2 text-ink-500 text-[11px]">{s.lastMessageAt ? new Date(s.lastMessageAt).toLocaleString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-sm text-ink-400">尚无 A2A 会话</div>
        )}
      </section>
    </main>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">{label}</div>
      <code className="block mt-1 text-[11px] font-mono bg-cream-50 border border-cream-300 px-2 py-1.5 rounded truncate">{value}</code>
    </div>
  );
}
