'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import { gatewayApi, type GatewayConnection } from '@/lib/workstation-api';

export interface GatewaySelection { connectionId?: string; modelId?: string }

export function GatewaySelector({
  value,
  onChange,
  disabled,
  requireConnection = false,
  modelOptional = false,
}: {
  value: GatewaySelection;
  onChange: (value: GatewaySelection) => void;
  disabled?: boolean;
  requireConnection?: boolean;
  modelOptional?: boolean;
}) {
  const [connections, setConnections] = useState<GatewayConnection[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const listId = useId();
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    gatewayApi.listConnections(ctrl.signal).then((rows) => {
      setConnections(rows.filter((row) => row.enabled));
      setError(false);
    }).catch(() => { if (!ctrl.signal.aborted) setError(true); }).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [revision]);
  const current = connections.find((row) => row.id === value.connectionId);
  const capability = current?.modelCapabilities?.find((model) => model.modelId === value.modelId?.trim());
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 px-1 pb-1 text-xs text-ink-500">
      <SlidersHorizontal size={13} aria-hidden />
      <select aria-label="模型连接" disabled={disabled || loading} value={value.connectionId ?? ''} onChange={(event) => {
        const row = connections.find((c) => c.id === event.target.value);
        const preferred = row && [row.defaultModel, ...row.models].find((model) => model && row.modelCapabilities?.find((entry) => entry.modelId === model)?.toolCalling !== false);
        onChange(row ? { connectionId: row.id, modelId: preferred || row.defaultModel || row.models[0] || '' } : {});
      }} className="h-8 min-w-0 max-w-[210px] rounded-full border border-white bg-white/80 px-3 text-ink-700 shadow-soft outline-none focus:border-claude-500 disabled:opacity-60">
        <option value="">{loading ? '读取模型连接…' : requireConnection ? '请选择模型连接' : '平台默认模型'}</option>
        {connections.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>
      {value.connectionId && <>
        <input aria-label="模型名称" list={listId} value={value.modelId ?? ''} onChange={(event) => onChange({ ...value, modelId: event.target.value })} disabled={disabled} placeholder="输入模型 ID" maxLength={200} className="order-4 h-8 min-w-0 w-full flex-none rounded-full border border-white bg-white/80 px-3 text-ink-700 shadow-soft outline-none focus:border-claude-500 sm:order-none sm:w-auto sm:max-w-[240px] sm:flex-1" />
        <datalist id={listId}>{current?.models.map((model) => <option key={model} value={model} />)}</datalist>
      </>}
      <button type="button" aria-label="刷新模型连接" title="刷新模型连接" disabled={disabled || loading} onClick={() => setRevision((r) => r + 1)} className="rounded-full p-2 hover:bg-white disabled:opacity-40"><RefreshCw size={12} className={loading ? 'animate-spin' : ''} /></button>
      <Link href="/connections" className="ml-auto whitespace-nowrap hover:text-ink-900">{error ? '连接读取失败 · 前往检查' : '管理连接'}</Link>
      {value.connectionId && !value.modelId?.trim() && <span className={`w-full ${modelOptional ? 'text-ink-400' : 'text-amber-700'}`}>{modelOptional ? '使用连接的默认模型' : '请填写模型 ID，或在连接管理中发现模型。'}</span>}
      {value.connectionId && value.modelId?.trim() && <span className={`w-full text-[10px] ${capability?.toolCalling === false || capability?.toolProbeStatus === 'failed' ? 'text-amber-700' : 'text-ink-400'}`} role={capability?.toolCalling === false ? 'alert' : undefined}>{capability?.toolCallingVerified ? '工具闭环已验证' : capability?.toolCalling === false ? '此模型不支持 Agent 工具，请切换模型' : capability?.toolProbeStatus === 'failed' ? '工具闭环验证失败，请前往连接管理检查' : capability?.toolCalling === true ? '模型声明支持工具，尚未验证完整调用' : '工具能力尚未确认，可在连接管理运行闭环测试'}{capability?.contextWindowTokens ? ` · ${capability.contextWindowTokens.toLocaleString()} tokens 上下文` : ''}</span>}
    </div>
  );
}
