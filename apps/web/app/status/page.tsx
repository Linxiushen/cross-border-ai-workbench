import { Suspense } from 'react';
import { ResourceHeader } from '@/components/marketing-chrome';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Neptune.AI · System Status' };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type Overall = 'operational' | 'degraded' | 'outage';

type Component = {
  key: string;
  label: string;
  status: Overall;
  uptime24h: number; // fraction 0..1
};

type Incident = {
  id: string;
  title: string;
  severity: 'minor' | 'major' | 'critical' | string;
  startedAt: string;
  resolvedAt?: string | null;
};

/**
 * Shape returned by GET /api/v1/status. We accept BOTH the current backend
 * shape (`overall` + `components`) and the legacy `status`/`uptime24h` shape so
 * the page never silently falls through to a wrong badge if the contract drifts.
 */
type StatusReport = {
  overall?: Overall;
  status?: 'operational' | 'degraded' | 'down'; // legacy alias
  uptime24h?: number; // legacy top-level (fraction or percent)
  components?: Component[];
  incidents?: Incident[];
};

async function getStatus(): Promise<{ reachable: boolean; data: StatusReport }> {
  try {
    const r = await fetch(`${API_BASE}/api/v1/status`, { cache: 'no-store' });
    if (r.ok) return { reachable: true, data: await r.json() };
  } catch {}
  // Honest fallback: if the status backend itself is unreachable we DON'T claim
  // "operational" — we show an explicit "unknown" state instead of a false green.
  return { reachable: false, data: {} };
}

const TONE = {
  operational: { bg: 'bg-emerald-50', border: 'border-emerald-200', text: 'text-emerald-800', label: '全部服务正常运行' },
  degraded: { bg: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-800', label: '部分服务受影响' },
  outage: { bg: 'bg-red-50', border: 'border-red-200', text: 'text-red-800', label: '服务中断' },
  unknown: { bg: 'bg-cream-200', border: 'border-cream-400', text: 'text-ink-500', label: '状态暂不可用' },
} as const;

function normalizeOverall(reachable: boolean, s: StatusReport): keyof typeof TONE {
  if (!reachable) return 'unknown';
  if (s.overall) return s.overall;
  if (s.status === 'down') return 'outage';
  if (s.status) return s.status;
  return 'operational';
}

function uptimePercent(s: StatusReport): number | undefined {
  if (typeof s.uptime24h === 'number') return s.uptime24h <= 1 ? s.uptime24h * 100 : s.uptime24h;
  if (s.components?.length) return Math.min(...s.components.map((c) => c.uptime24h)) * 100;
  return undefined;
}

export default async function StatusPage() {
  const { reachable, data: s } = await getStatus();
  const overall = normalizeOverall(reachable, s);
  const tone = TONE[overall];
  const uptime = uptimePercent(s);

  return (
    <main className="min-h-screen bg-cream-200 pb-10">
      <ResourceHeader active="status" />
      <Suspense fallback={null}>
        <div className="max-w-3xl mx-auto px-6 py-10">
          <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
            SYSTEM STATUS
          </div>
          <h1 className="text-3xl font-semibold sm:text-4xl text-ink-900 tracking-tight">Neptune.AI 状态</h1>

          <div className={`mt-6 ${tone.bg} ${tone.border} border rounded-[24px] p-6 flex flex-wrap items-center justify-between gap-4`}>
            <div>
              <div className={`text-xs uppercase tracking-eyebrow ${tone.text} font-medium`}>当前状态</div>
              <div className={`mt-2 text-2xl font-semibold ${tone.text}`}>{tone.label}</div>
            </div>
            {typeof uptime === 'number' && (
              <div className="text-right">
                <div className="text-xs uppercase tracking-eyebrow text-ink-500">24h 可用率</div>
                <div className="text-3xl font-semibold text-ink-900 tabular-nums">{uptime.toFixed(2)}%</div>
              </div>
            )}
          </div>

          {(s.components ?? []).length > 0 && (
            <section className="mt-8">
              <h2 className="text-lg font-semibold text-ink-900 mb-4">组件</h2>
              <ul className="material-card divide-y divide-cream-300 bg-white rounded-[22px]">
                {s.components!.map((c) => {
                  const ct = TONE[c.status] ?? TONE.unknown;
                  return (
                    <li key={c.key} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className={`inline-block w-2 h-2 rounded-full ${c.status === 'operational' ? 'bg-emerald-500' : c.status === 'degraded' ? 'bg-amber-500' : 'bg-red-500'}`} />
                        <span className="text-sm text-ink-900">{c.label}</span>
                      </div>
                      <span className={`text-xs tabular-nums ${ct.text}`}>{(c.uptime24h * 100).toFixed(2)}%</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className="mt-10">
            <h2 className="text-lg font-semibold text-ink-900 mb-4">近期事件</h2>
            {(s.incidents ?? []).length > 0 ? (
              <ul className="space-y-3">
                {s.incidents!.map((inc) => (
                  <li key={inc.id} className="material-card bg-white rounded-[20px] p-5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium text-ink-900">{inc.title}</div>
                        <div className="text-xs text-ink-500 mt-1">
                          {new Date(inc.startedAt).toLocaleString()}
                          {inc.resolvedAt && ` → ${new Date(inc.resolvedAt).toLocaleString()}`}
                        </div>
                      </div>
                      <SeverityBadge sev={inc.severity} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="material-card bg-white rounded-[22px] p-8 text-center text-sm text-ink-400">
                过去 90 天无重大事件 ✨
              </div>
            )}
          </section>

          <footer className="mt-10 text-center text-xs text-ink-500">
            <a className="hover:text-claude-orange" href="/changelog">查看变更日志 →</a>
            <span className="mx-2">·</span>
            <a className="hover:text-claude-orange" href="/help">帮助中心</a>
          </footer>
        </div>
      </Suspense>
    </main>
  );
}

function SeverityBadge({ sev }: { sev: string }) {
  const tone: Record<string, string> = {
    minor: 'bg-amber-50 text-amber-700 border-amber-200',
    major: 'bg-orange-50 text-orange-700 border-orange-200',
    critical: 'bg-red-50 text-red-700 border-red-200',
  };
  return (
    <span className={`text-[10px] uppercase px-2 py-0.5 rounded border ${tone[sev] ?? ''}`}>{sev}</span>
  );
}
