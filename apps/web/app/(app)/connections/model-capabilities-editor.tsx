'use client';

import { useRef, useState } from 'react';
import { gatewayApi, type GatewayConnection, type GatewayModelConfig } from '@/lib/workstation-api';
import { Button, Field, Input } from '@/components/ui/primitives';
import { ModalBody, ModalFooter } from '@/components/ui/responsive-modal';
import { friendlyError } from '@/lib/error-message';

const SELECT = 'h-9 w-full rounded-md border border-cream-400 bg-cream-100 px-3 text-sm text-ink-800 focus:outline-none focus:shadow-ringClaude';
const triState = (value: boolean | null | undefined) => value == null ? '' : String(value);

export function ModelCapabilitiesEditor({ connection, modelId, onSaved, onClose, onSavingChange }: {
  connection: GatewayConnection; modelId: string; onSaved: (connection: GatewayConnection) => void;
  onClose: () => void; onSavingChange: (saving: boolean) => void;
}) {
  const current = connection.modelCapabilities?.find((model) => model.modelId === modelId);
  const [tools, setTools] = useState(triState(current?.toolCalling));
  const [vision, setVision] = useState(triState(current?.vision));
  const [contextWindow, setContextWindow] = useState(current?.contextWindowTokens?.toString() ?? '');
  const [maxInput, setMaxInput] = useState(current?.maxInputTokens?.toString() ?? '');
  const [output, setOutput] = useState(current?.maxOutputTokens?.toString() ?? '');
  const [reasoning, setReasoning] = useState(current?.reasoningEffort ?? '');
  const [thinking, setThinking] = useState(triState(current?.enableThinking));
  const bailianChat = connection.protocol === 'openai_chat_completions' && ['dashscope', 'aliyun', 'bailian'].includes(connection.source.trim().toLowerCase());
  const [tokenParameter, setTokenParameter] = useState(current?.outputTokenParameter ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    setError('');
    if (contextWindow && output && Number(output) >= Number(contextWindow)) { setError('输出上限必须小于上下文窗口。'); return; }
    pending.current = true; setSaving(true); onSavingChange(true);
    const config: GatewayModelConfig = {
      modelId,
      ...(tools ? { toolCalling: tools === 'true' } : {}),
      ...(vision ? { vision: vision === 'true' } : {}),
      ...(contextWindow ? { contextWindowTokens: Number(contextWindow) } : {}),
      ...(maxInput ? { maxInputTokens: Number(maxInput) } : {}),
      ...(output ? { maxOutputTokens: Number(output) } : {}),
      ...(reasoning ? { reasoningEffort: reasoning as GatewayModelConfig['reasoningEffort'] } : {}),
      ...(bailianChat && thinking ? { enableThinking: thinking === 'true' } : {}),
      ...(tokenParameter ? { outputTokenParameter: tokenParameter as GatewayModelConfig['outputTokenParameter'] } : {}),
    };
    try { onSaved(await gatewayApi.updateConnection(connection.id, { modelConfigs: [config] })); }
    catch (cause) { setError(friendlyError(cause)); }
    finally { pending.current = false; setSaving(false); onSavingChange(false); }
  };

  return <form onSubmit={save}>
    <ModalBody className="space-y-4">
      <p className="break-all font-mono text-xs text-ink-700">{modelId}</p>
      <p className="text-xs leading-5 text-ink-500">按服务实际能力配置。声明支持工具不代表已经验证；保存配置后，请对该模型运行工具闭环测试。</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="工具调用"><select className={SELECT} value={tools} onChange={(event) => setTools(event.target.value)} disabled={saving}><option value="">跟随服务声明 / 未知</option><option value="true">支持 Agent 工具</option><option value="false">不支持工具</option></select></Field>
        <Field label="图片输入"><select className={SELECT} value={vision} onChange={(event) => setVision(event.target.value)} disabled={saving}><option value="">跟随服务声明 / 未知</option><option value="true">支持图片</option><option value="false">仅文本</option></select></Field>
        <Field label="上下文窗口（tokens）" hint="留空使用服务元数据或部署默认预算。"><Input type="number" min={2048} max={2_000_000} step={1} value={contextWindow} onChange={(event) => setContextWindow(event.target.value)} disabled={saving} placeholder="例如 128000" /></Field>
        <Field label="最大输入（tokens）" hint="服务独立的输入限制；还会应用上下文安全预留和部署上限。"><Input type="number" min={128} max={2_000_000} step={1} value={maxInput} onChange={(event) => setMaxInput(event.target.value)} disabled={saving} placeholder="留空跟随服务声明" /></Field>
        <Field label="最大输出（tokens）" hint="Agent 每次调用还会应用自身的输出预算。"><Input type="number" min={128} max={2_000_000} step={1} value={output} onChange={(event) => setOutput(event.target.value)} disabled={saving} placeholder="例如 8192" /></Field>
        {connection.protocol !== 'anthropic_messages' && <Field label="推理强度" hint="只选择上游明确支持的值；更低强度通常有助于缩短响应。"><select className={SELECT} value={reasoning} onChange={(event) => setReasoning(event.target.value as typeof reasoning)} disabled={saving}><option value="">服务默认</option>{['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => <option key={level} value={level}>{level}</option>)}</select></Field>}
        {bailianChat && <Field label="深度思考" hint="仅百炼 Chat 模型生效。关闭通常有助于缩短响应；仅思考模型不能关闭。"><select className={SELECT} value={thinking} onChange={(event) => setThinking(event.target.value)} disabled={saving}><option value="">服务默认</option><option value="true">开启思考</option><option value="false">关闭思考</option></select></Field>}
        {connection.protocol === 'openai_chat_completions' && <Field label="输出参数格式"><select className={SELECT} value={tokenParameter} onChange={(event) => setTokenParameter(event.target.value as typeof tokenParameter)} disabled={saving}><option value="">自动 / 服务声明</option><option value="max_tokens">max_tokens</option><option value="max_completion_tokens">max_completion_tokens</option></select></Field>}
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </ModalBody>
    <ModalFooter><Button type="button" variant="ghost" disabled={saving} onClick={onClose}>取消</Button><Button type="submit" loading={saving}>保存模型配置</Button></ModalFooter>
  </form>;
}
