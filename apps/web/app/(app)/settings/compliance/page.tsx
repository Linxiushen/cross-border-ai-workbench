'use client';

import { useCallback, useEffect, useState } from 'react';
import { complianceApi } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DsarTable, RetentionTable, AuditTable } from './_components/tables';

type Tab = 'overview' | 'dsar' | 'retention' | 'audit';

export default function CompliancePage() {
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-6xl mx-auto">
      <h1 className="text-2xl font-semibold mb-1">合规 (SOC2 / GDPR)</h1>
      <p className="text-sm text-ink-600 mb-6">数据主体请求 · 访问审计 · 保留策略</p>
      <div className="border-b border-ink-200 mb-5 flex gap-1 overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
        {(['overview', 'dsar', 'retention', 'audit'] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap ${tab === t ? 'border-claude-orange text-claude-orange' : 'border-transparent text-ink-600 hover:text-ink-900'}`}>
            {t === 'overview' ? '总览' : t === 'dsar' ? 'DSAR 请求' : t === 'retention' ? '保留策略' : '访问审计'}
          </button>
        ))}
      </div>
      {tab === 'overview' && <OverviewTab />}
      {tab === 'dsar' && <DsarTab />}
      {tab === 'retention' && <RetentionTab />}
      {tab === 'audit' && <AuditTab />}
    </div>
  );
}

function OverviewTab() {
  const [ov, setOv] = useState<any>(null);
  useEffect(() => { complianceApi.overview().then(setOv).catch(() => {}); }, []);
  if (!ov) return <div className="text-sm text-ink-400 py-8">加载中…</div>;
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
      <Card label="待处理 DSAR" value={ov.dsarOpen} accent={ov.dsarOpen > 0 ? 'amber' : undefined} />
      <Card label="超期 DSAR" value={ov.dsarOverdue} accent={ov.dsarOverdue > 0 ? 'red' : 'green'} />
      <Card label="启用的保留策略" value={ov.retentionPoliciesActive} />
      <Card label="30天访问审计事件" value={ov.auditEventsLast30d} />
    </div>
  );
}

function DsarTab() {
  const [list, setList] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ subjectEmail: '', type: 'export' as const, reason: '' });
  const [result, setResult] = useState<any>(null);

  const load = useCallback(() => { complianceApi.listDsar().then(setList).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const create = async () => { await complianceApi.createDsar(form.subjectEmail, form.type, form.reason); setCreating(false); setForm({ subjectEmail: '', type: 'export', reason: '' }); load(); };
  const process = async (r: any) => {
    if (r.type === 'export') { const res = await complianceApi.processExport(r.id); setResult(res); }
    else if (r.type === 'delete') { if (!(await confirmDialog({ title: '确认执行删除/匿名化?', body: '该操作不可逆,将永久删除或匿名化相关数据。', confirmText: '执行', danger: true }))) return; const res = await complianceApi.processDelete(r.id); setResult(res); }
    load();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:justify-end">
        <button onClick={() => setCreating(true)} className="bg-claude-orange text-white px-4 py-2 rounded-md text-sm w-full sm:w-auto">+ 新建 DSAR</button>
      </div>
      {creating && (
        <div className="border border-ink-200 rounded-lg p-4 space-y-3">
          <input placeholder="数据主体邮箱" value={form.subjectEmail} onChange={(e) => setForm({ ...form, subjectEmail: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as any })} className="w-full sm:w-auto border border-ink-200 rounded px-3 py-2 text-sm">
            <option value="export">导出（数据可携带权）</option><option value="delete">删除（被遗忘权）</option><option value="rectify">更正</option>
          </select>
          <input placeholder="原因（可选）" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <div className="flex flex-col sm:flex-row sm:justify-end gap-2"><button onClick={() => setCreating(false)} className="text-sm text-ink-500 px-3 py-1.5">取消</button><button onClick={create} disabled={!form.subjectEmail} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">创建</button></div>
        </div>
      )}
      {result && (
        <div className="border border-emerald-200 bg-emerald-50 rounded-lg p-4">
          <div className="flex justify-between"><span className="text-sm font-medium">处理结果</span><button onClick={() => setResult(null)} className="text-xs text-ink-500">✕</button></div>
          <pre className="text-[11px] font-mono mt-2 overflow-x-auto max-h-40">{JSON.stringify(result.summary, null, 2)}</pre>
        </div>
      )}
      <DsarTable rows={list} onProcess={process} empty={<Empty hint="无 DSAR 请求" />} />
    </div>
  );
}

function RetentionTab() {
  const [policies, setPolicies] = useState<any[]>([]);
  const [dataTypes, setDataTypes] = useState<string[]>([]);
  const [form, setForm] = useState({ dataType: '', days: 90 });
  const load = useCallback(() => {
    complianceApi.listPolicies().then(setPolicies).catch(() => {});
    complianceApi.dataTypes().then((r) => setDataTypes(r.dataTypes)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async () => { if (!form.dataType) return; await complianceApi.upsertPolicy(form.dataType, form.days); load(); };
  const run = async (id: string) => { const r = await complianceApi.runPolicy(id); toast.success(`已清理 ${r.deleted} 行 ${r.dataType}`); load(); };
  return (
    <div className="space-y-4">
      <div className="border border-ink-200 rounded-lg p-4 flex flex-col sm:flex-row flex-wrap gap-2 sm:items-end">
        <div className="flex-1 w-full sm:w-auto min-w-[12rem]">
          <label className="text-xs text-ink-500">数据类型</label>
          <select value={form.dataType} onChange={(e) => setForm({ ...form, dataType: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1">
            <option value="">选择…</option>
            {dataTypes.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <div className="w-full sm:w-32">
          <label className="text-xs text-ink-500">保留天数</label>
          <input type="number" value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
        </div>
        <button onClick={save} disabled={!form.dataType} className="bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50 w-full sm:w-auto">设置</button>
      </div>
      <RetentionTable rows={policies} onRun={run} empty={<Empty hint="无保留策略（默认无限期保留）" />} />
    </div>
  );
}

function AuditTab() {
  const [logs, setLogs] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [action, setAction] = useState('');
  const load = useCallback(() => {
    complianceApi.queryAudit({ action: action || undefined, limit: 100 }).then(setLogs).catch(() => {});
    complianceApi.auditStats(30).then(setStats).catch(() => {});
  }, [action]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-4">
      {stats && (
        <div className="flex gap-3 flex-wrap">
          {stats.byAction.map((a: any) => <div key={a.action} className="border border-ink-100 bg-white rounded-lg px-4 py-2 min-w-[5.5rem]"><div className="text-lg font-semibold">{a.count}</div><div className="text-xs text-ink-500">{a.action}</div></div>)}
        </div>
      )}
      <select value={action} onChange={(e) => setAction(e.target.value)} className="w-full sm:w-auto border border-ink-200 rounded px-3 py-1.5 text-sm">
        <option value="">全部动作</option><option value="read">read</option><option value="export">export</option><option value="update">update</option><option value="delete">delete</option>
      </select>
      <AuditTable rows={logs} empty={<Empty hint="无访问审计记录" />} />
    </div>
  );
}

function Card({ label, value, accent }: { label: string; value: number; accent?: 'red' | 'green' | 'amber' }) {
  const c = accent === 'red' ? 'text-red-600' : accent === 'green' ? 'text-emerald-700' : accent === 'amber' ? 'text-amber-600' : 'text-ink-900';
  return <div className="border border-ink-100 bg-white rounded-lg p-4"><div className="text-xs text-ink-500">{label}</div><div className={`text-2xl font-semibold mt-1 ${c}`}>{value}</div></div>;
}
function Empty({ hint }: { hint: string }) { return <div className="py-10 text-center text-sm text-ink-400">{hint}</div>; }
