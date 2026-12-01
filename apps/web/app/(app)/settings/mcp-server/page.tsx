'use client';

import { Suspense, useEffect, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';

// Public API base — shown in the copy-paste config users put in their MCP client.
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
// The page's OWN data fetches go same-origin (relative) so they're proxied by
// Caddy with the user's token — avoids cross-origin auth/CORS surprises.

type Session = {
  id: string;
  clientName?: string | null;
  ip?: string | null;
  startedAt: string;
  endedAt?: string | null;
  callCount: number;
};

export default function McpServerPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`/api/v1/mcp/sessions`, {
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        if (r.ok) {
          const data = await r.json();
          setSessions(Array.isArray(data) ? data : data.items ?? []);
        }
      } catch {}
      setLoading(false);
    })();
  }, []);

  const mcpUrl = `${API_BASE}/api/v1/mcp`;
  const claudeConfig = JSON.stringify(
    {
      mcpServers: {
        neptune: {
          url: mcpUrl,
          headers: { Authorization: 'Token <YOUR_NEPTUNE_PAT>' },
        },
      },
    },
    null,
    2,
  );

  const copy = (s: string, msg: string) => {
    navigator.clipboard?.writeText(s).then(
      () => toast.success(msg),
      () => toast.error('复制失败'),
    );
  };

  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      <div className="mb-8">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
          MCP SERVER · SELF-HOST
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
          把 Neptune 当 MCP 服务器接入
        </h1>
        <p className="text-sm text-ink-500 mt-2 max-w-2xl">
          外部 AI 客户端 (Claude Desktop / Cursor / 自研 Agent) 可以通过 MCP 协议直接调用 Neptune
          的 30+ 内置工具。需要先在<a className="underline text-claude-orange ml-1" href="/settings/api-tokens">访问令牌页</a>生成一个带 mcp:invoke scope 的 PAT。
        </p>
      </div>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
        <div className="bg-white border border-cream-400 rounded-2xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="font-serif text-lg text-ink-900">服务端点</h2>
          </div>
          <div className="space-y-3 text-sm">
            <Field label="MCP Base URL" value={mcpUrl} onCopy={copy} />
            <Field label="Manifest" value={`${mcpUrl}/manifest`} onCopy={copy} />
            <Field label="Tools List" value={`${mcpUrl}/tools`} onCopy={copy} />
            <Field label="Invoke" value={`POST ${mcpUrl}/invoke`} onCopy={copy} />
          </div>
        </div>

        <div className="bg-white border border-cream-400 rounded-2xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="font-serif text-lg text-ink-900">Claude Desktop 配置</h2>
            <button
              onClick={() => copy(claudeConfig, '已复制 Claude 配置')}
              className="text-xs px-2 py-1 rounded border border-cream-400 hover:bg-cream-50"
            >
              复制 JSON
            </button>
          </div>
          <pre className="text-[11px] font-mono bg-ink-50 text-ink-700 p-3 rounded overflow-x-auto whitespace-pre-wrap">
{claudeConfig}
          </pre>
          <div className="mt-3 text-[11px] text-ink-500">
            把上面 JSON 合并到 <code className="text-[10px] bg-cream-100 px-1 rounded">claude_desktop_config.json</code>,把 <code>&lt;YOUR_NEPTUNE_PAT&gt;</code> 换成你的 PAT。
          </div>
        </div>
      </section>

      <section className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-cream-200">
          <h2 className="font-serif text-lg text-ink-900">最近会话</h2>
          <div className="text-xs text-ink-500 mt-0.5">外部客户端的 MCP 调用记录</div>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-ink-400">加载中…</div>
        ) : sessions && sessions.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-cream-100 text-ink-500">
                <tr>
                  <th scope="col" className="text-left px-4 py-2 font-medium">客户端</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">IP</th>
                  <th scope="col" className="text-right px-4 py-2 font-medium">调用</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">开始</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">结束</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id} className="border-t border-cream-200">
                    <td className="px-4 py-2">{s.clientName ?? '—'}</td>
                    <td className="px-4 py-2 font-mono text-[11px]">{s.ip ?? '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{s.callCount}</td>
                    <td className="px-4 py-2 text-ink-500 text-[11px]">{new Date(s.startedAt).toLocaleString()}</td>
                    <td className="px-4 py-2 text-ink-500 text-[11px]">{s.endedAt ? new Date(s.endedAt).toLocaleString() : 'active'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-sm text-ink-400">尚无 MCP 会话 · 用 Claude Desktop 连上来后会出现在这里</div>
        )}
      </section>
    </main>
  );
}

function Field({
  label,
  value,
  onCopy,
}: {
  label: string;
  value: string;
  onCopy: (s: string, msg: string) => void;
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">{label}</div>
      <div className="mt-1 flex items-center gap-2">
        <code className="flex-1 text-[11px] font-mono bg-cream-50 border border-cream-300 px-2 py-1.5 rounded truncate">{value}</code>
        <button
          onClick={() => onCopy(value, `已复制 ${label}`)}
          className="text-[11px] px-2 py-1 rounded border border-cream-400 hover:bg-cream-50"
        >
          复制
        </button>
      </div>
    </div>
  );
}
