'use client';

/**
 * NodeConfigPanel —— 右侧配置面板, 选中节点/边 时显示对应表单.
 *
 * 与老 NodeInspector 的差别:
 *   - 多 tab 视图:基础 / 参数 / 重试 / 触发 / 调试
 *   - "参数" 表单的每个 string 字段都走 ExpressionEditor(带补全)
 *   - "触发" 仅在 manual_input / noop 等起点节点 显示
 *   - "调试" 显示 readOnly 时的最近一次运行 outputs
 *   - 顶部展示分类徽章 + 错误/警告数, 与画布节点呈现一致
 */

import { useMemo, useState } from 'react';
import type { CanvasNode, CanvasEdge } from '@/lib/workflow-engine/canvas-store';
import { useCanvasStore } from '@/lib/workflow-engine/canvas-store';
import {
  PALETTE_CATEGORIES, paletteCategoryOf, paletteLabelOf, paletteColorOf, STICKY_TYPE,
} from '../palette/palette-categories';
import { ExpressionEditor } from '../expression/expression-editor';
import { RetryPolicyEditor } from './retry-policy-editor';
import { TriggerEditor, type TriggerConfig } from './trigger-editor';

export interface NodeIssues {
  errors: string[];
  warnings: string[];
  missing: string[];
}

interface ParamSpec {
  type?: string;
  required?: boolean;
  description?: string;
}

interface Props {
  /** 当前选中的节点(或 null = 显示边 / 空状态) */
  selectedNode: CanvasNode | null;
  /** 当前选中的边 */
  selectedEdge: CanvasEdge | null;
  /** 全部节点(给 expression-editor 做补全) */
  allNodes: CanvasNode[];
  /** 节点类型 → paramsSchema */
  schemaByType: Map<string, Record<string, ParamSpec>>;
  /** 节点 -> 校验问题 */
  issue?: NodeIssues;
  /** workflow.inputs 顶层 key */
  inputsKeys?: string[];
  /** 最近一次 run 该节点的步骤产出(只读调试) */
  lastStepOutputs?: unknown;
  readOnly?: boolean;
  onRunFromHere?: (nodeId: string) => void;
  /** webhook URL base, 由外层注入 */
  webhookBaseUrl?: string;
}

type Tab = 'basic' | 'params' | 'retry' | 'trigger' | 'debug';

export function NodeConfigPanel({
  selectedNode, selectedEdge, allNodes, schemaByType, issue,
  inputsKeys, lastStepOutputs, readOnly, onRunFromHere, webhookBaseUrl,
}: Props) {
  if (selectedEdge) {
    return <EdgePanel edge={selectedEdge} allNodes={allNodes} inputsKeys={inputsKeys} schemaByType={schemaByType} readOnly={readOnly} />;
  }
  if (!selectedNode) {
    return <EmptyHint />;
  }
  return (
    <NodePanel
      node={selectedNode}
      allNodes={allNodes}
      schemaByType={schemaByType}
      issue={issue}
      inputsKeys={inputsKeys}
      lastStepOutputs={lastStepOutputs}
      readOnly={readOnly}
      onRunFromHere={onRunFromHere}
      webhookBaseUrl={webhookBaseUrl}
    />
  );
}

// ─── 节点面板 ───
function NodePanel({
  node, allNodes, schemaByType, issue, inputsKeys, lastStepOutputs, readOnly, onRunFromHere, webhookBaseUrl,
}: Required<Pick<Props, 'allNodes' | 'schemaByType'>> & {
  node: CanvasNode;
  issue?: NodeIssues;
  inputsKeys?: string[];
  lastStepOutputs?: unknown;
  readOnly?: boolean;
  onRunFromHere?: (nodeId: string) => void;
  webhookBaseUrl?: string;
}) {
  const isSticky = node.type === STICKY_TYPE;
  const isEntry = node.type === 'manual_input' || node.type === 'noop';
  const [tab, setTab] = useState<Tab>(isSticky ? 'basic' : 'params');
  const cat = PALETTE_CATEGORIES[paletteCategoryOf(node.type)];

  const patchNode = useCanvasStore((s) => s.patchNode);
  const deleteNode = useCanvasStore((s) => s.deleteNode);

  const errCount = (issue?.errors?.length ?? 0) + (issue?.missing?.length ?? 0);
  const warnCount = issue?.warnings?.length ?? 0;

  const tabs: { key: Tab; label: string; hidden?: boolean }[] = (
    [
      { key: 'basic', label: '基础' },
      { key: 'params', label: '参数', hidden: isSticky },
      { key: 'retry', label: '重试', hidden: isSticky },
      { key: 'trigger', label: '触发', hidden: !isEntry || isSticky },
      { key: 'debug', label: '调试', hidden: !readOnly || lastStepOutputs == null },
    ] as { key: Tab; label: string; hidden?: boolean }[]
  ).filter((t) => !t.hidden);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-cream-300/60 px-4 pb-3 pt-4">
        <div className="flex items-center gap-2 mb-1.5">
          <span
            className="text-[10px] uppercase tracking-wider text-white rounded px-1.5 py-0.5"
            style={{ background: paletteColorOf(node.type) }}
          >{isSticky ? '便签' : cat.label}</span>
          {!isSticky && !readOnly && onRunFromHere && (
            <button
              type="button" onClick={() => onRunFromHere(node.id)}
              className="ml-auto text-[11px] text-claude-orange hover:underline"
              title="从此节点开始重新执行"
            >▶ 从此重跑</button>
          )}
          {!readOnly && (
            <button
              type="button"
              onClick={() => { if (confirm('删除该节点?')) deleteNode(node.id); }}
              className={(!isSticky && !readOnly && onRunFromHere ? '' : 'ml-auto ') + 'text-[11px] text-red-500 hover:text-red-700'}
            >删除</button>
          )}
        </div>
        <div className="text-xs font-mono text-ink-400">{node.id} <span className="text-ink-300">·</span> {node.type}</div>
        {(errCount > 0 || warnCount > 0) && (
          <div className="mt-2 space-y-1">
            {(issue?.errors ?? []).map((e, i) => <div key={`e${i}`} className="text-[11px] text-red-700 bg-red-50 rounded px-1.5 py-0.5">✕ {e}</div>)}
            {(issue?.missing ?? []).map((m, i) => <div key={`m${i}`} className="text-[11px] text-red-700 bg-red-50 rounded px-1.5 py-0.5">✕ 缺失参数:{m}</div>)}
            {(issue?.warnings ?? []).map((w, i) => <div key={`w${i}`} className="text-[11px] text-amber-700 bg-amber-50 rounded px-1.5 py-0.5">⚠ {w}</div>)}
          </div>
        )}
      </div>

      <div className="material-inset mx-3 mt-3 flex shrink-0 items-center gap-1 rounded-2xl p-1">
        {tabs.map((t) => (
          <button
            type="button" key={t.key}
            onClick={() => setTab(t.key)}
            className={
              'text-[11px] px-3 py-2 rounded-xl transition-colors ' +
              (tab === t.key
                ? 'text-ink-900 bg-white shadow-soft'
                : 'text-ink-500 hover:text-ink-800')
            }
            aria-pressed={tab === t.key}
          >{t.label}</button>
        ))}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {tab === 'basic' && (
          <BasicTab node={node} onPatch={(p) => patchNode(node.id, p)} disabled={readOnly} isSticky={isSticky} />
        )}
        {tab === 'params' && !isSticky && (
          <ParamsTab
            node={node}
            schema={schemaByType.get(node.type) ?? {}}
            missing={issue?.missing ?? []}
            allNodes={allNodes}
            inputsKeys={inputsKeys ?? []}
            schemaByType={schemaByType}
            onPatch={(params) => patchNode(node.id, { params })}
            disabled={readOnly}
          />
        )}
        {tab === 'retry' && !isSticky && (
          <RetryPolicyEditor
            value={{
              retries: node.retries,
              retryBackoffSec: node.retryBackoffSec,
              timeoutSec: node.timeoutSec,
              continueOnError: node.continueOnError,
            }}
            onChange={(v) => patchNode(node.id, v)}
            disabled={readOnly}
          />
        )}
        {tab === 'trigger' && isEntry && !isSticky && (
          <TriggerEditor
            value={(node.params?.trigger as TriggerConfig) ?? { kind: 'manual' }}
            onChange={(t) => patchNode(node.id, { params: { ...node.params, trigger: t } })}
            disabled={readOnly}
            webhookBaseUrl={webhookBaseUrl}
          />
        )}
        {tab === 'debug' && (
          <DebugTab outputs={lastStepOutputs} />
        )}
      </div>
    </div>
  );
}

function BasicTab({ node, onPatch, disabled, isSticky }: {
  node: CanvasNode; onPatch: (p: Partial<CanvasNode>) => void; disabled?: boolean; isSticky: boolean;
}) {
  if (isSticky) {
    return (
      <div className="space-y-2">
        <label className="text-sm font-medium text-ink-700 block">便签正文</label>
        <textarea
          rows={8} disabled={disabled}
          value={node.stickyText ?? ''}
          onChange={(e) => onPatch({ stickyText: e.target.value })}
          placeholder="写下设计意图 / TODO / 复盘要点…"
          className="w-full border border-ink-200 rounded px-2.5 py-1.5 text-sm outline-none focus:border-claude-orange disabled:bg-cream-100 resize-y"
        />
        <div className="text-[10px] text-ink-400">便签不会被工作流执行, 仅用于画布注释.</div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div>
        <label className="text-sm font-medium text-ink-700 block mb-1">显示名</label>
        <input
          value={node.label ?? ''} disabled={disabled}
          onChange={(e) => onPatch({ label: e.target.value })}
          placeholder={node.type}
          className="w-full border border-ink-200 rounded px-2.5 py-1.5 text-sm outline-none focus:border-claude-orange disabled:bg-cream-100"
        />
      </div>
      <div>
        <label className="text-sm font-medium text-ink-700 block mb-1">节点 ID</label>
        <input
          value={node.id} disabled
          className="w-full border border-cream-400 rounded px-2.5 py-1.5 text-sm font-mono bg-cream-50 text-ink-600"
        />
        <div className="text-[10px] text-ink-400 mt-0.5">下游节点用 <span className="font-mono">{`{{${node.id}.outputs.x}}`}</span> 引用</div>
      </div>
      <ColorOverride
        value={node.colorOverride}
        onChange={(c) => onPatch({ colorOverride: c })}
        disabled={disabled}
      />
    </div>
  );
}

function ColorOverride({ value, onChange, disabled }: { value?: string; onChange: (c?: string) => void; disabled?: boolean }) {
  const TAGS = [
    { name: '默认', value: '' },
    { name: '橙', value: '#0F8F6F' },
    { name: '青', value: '#0891b2' },
    { name: '绿', value: '#0d9488' },
    { name: '紫', value: '#7c3aed' },
    { name: '灰', value: '#64748b' },
  ];
  return (
    <div>
      <label className="text-sm font-medium text-ink-700 block mb-1">配色</label>
      <div className="flex gap-1.5">
        {TAGS.map((t) => (
          <button
            type="button" key={t.value || 'reset'} disabled={disabled}
            onClick={() => onChange(t.value || undefined)}
            title={t.name}
            className={
              'w-5 h-5 rounded-full border transition-transform hover:scale-110 ' +
              ((value ?? '') === t.value ? 'border-ink-700 ring-2 ring-cream-400' : 'border-cream-400')
            }
            style={{ background: t.value || '#ffffff' }}
          />
        ))}
      </div>
    </div>
  );
}

function ParamsTab({
  node, schema, missing, allNodes, inputsKeys, schemaByType, onPatch, disabled,
}: {
  node: CanvasNode;
  schema: Record<string, ParamSpec>;
  missing: string[];
  allNodes: CanvasNode[];
  inputsKeys: string[];
  schemaByType: Map<string, Record<string, ParamSpec>>;
  onPatch: (params: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  const entries = Object.entries(schema ?? {});
  if (entries.length === 0) {
    return <div className="text-xs text-ink-400 italic">该节点无参数</div>;
  }
  const set = (key: string, v: unknown) => onPatch({ ...node.params, [key]: v });
  return (
    <div className="space-y-3">
      {entries.map(([key, spec]) => {
        const isMissing = missing.includes(key);
        return (
          <ParamField
            key={key}
            fieldKey={key}
            spec={spec}
            value={node.params?.[key]}
            onChange={(v) => set(key, v)}
            invalid={isMissing}
            allNodes={allNodes}
            inputsKeys={inputsKeys}
            schemaByType={schemaByType}
            disabled={disabled}
          />
        );
      })}
    </div>
  );
}

const LONG_TEXT_KEYS = new Set([
  'prompt', 'goal', 'system', 'template', 'instruction', 'context',
  'rubric', 'body', 'content', 'condition', 'expr', 'predicate', 'query',
]);

function ParamField({
  fieldKey, spec, value, onChange, invalid, allNodes, inputsKeys, schemaByType, disabled,
}: {
  fieldKey: string;
  spec: ParamSpec;
  value: unknown;
  onChange: (v: unknown) => void;
  invalid: boolean;
  allNodes: CanvasNode[];
  inputsKeys: string[];
  schemaByType: Map<string, Record<string, ParamSpec>>;
  disabled?: boolean;
}) {
  const type = spec.type ?? 'string';
  const label = (
    <label className="flex items-center gap-1.5 text-xs font-medium text-ink-700 mb-1">
      <span className="font-mono">{fieldKey}</span>
      {spec.required && <span className="text-red-500">*</span>}
      <span className="text-ink-400 font-normal">{type}</span>
    </label>
  );
  return (
    <div>
      {label}
      {spec.description && <div className="text-[11px] text-ink-400 mb-1">{spec.description}</div>}
      <FieldInput
        fieldKey={fieldKey}
        type={type}
        value={value}
        onChange={onChange}
        invalid={invalid}
        allNodes={allNodes}
        inputsKeys={inputsKeys}
        schemaByType={schemaByType}
        disabled={disabled}
      />
    </div>
  );
}

function FieldInput({
  fieldKey, type, value, onChange, invalid, allNodes, inputsKeys, schemaByType, disabled,
}: {
  fieldKey: string;
  type: string;
  value: unknown;
  onChange: (v: unknown) => void;
  invalid: boolean;
  allNodes: CanvasNode[];
  inputsKeys: string[];
  schemaByType: Map<string, Record<string, ParamSpec>>;
  disabled?: boolean;
}) {
  if (type === 'boolean') {
    return (
      <label className="inline-flex items-center gap-2 text-sm">
        <input
          type="checkbox" disabled={disabled}
          checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)}
          className="accent-claude-orange"
        />
        <span className="text-ink-600">{value ? 'true' : 'false'}</span>
      </label>
    );
  }
  if (type === 'number' || type === 'integer') {
    return (
      <input
        type="number" disabled={disabled}
        value={typeof value === 'number' ? value : (value as string | undefined) ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        className={
          'w-full font-mono text-sm px-2.5 py-1.5 border rounded outline-none ' +
          (invalid ? 'border-red-400 bg-red-50' : 'border-ink-200 focus:border-claude-orange')
        }
      />
    );
  }
  if (type === 'array' || type === 'object') {
    return <JsonField value={value} onChange={onChange} invalid={invalid} kind={type as 'array' | 'object'} disabled={disabled} />;
  }

  // string —— 走 ExpressionEditor
  return (
    <ExpressionEditor
      value={typeof value === 'string' ? value : (value ?? '') as string}
      onChange={onChange}
      isTemplate
      rows={LONG_TEXT_KEYS.has(fieldKey) ? 4 : 2}
      placeholder="支持 {{节点id.outputs.字段}} 模板;Ctrl/⌘+Space 显示补全"
      nodes={allNodes}
      inputsKeys={inputsKeys}
      schemaByType={schemaByType}
      disabled={disabled}
      ariaLabel={fieldKey}
    />
  );
}

function JsonField({ value, onChange, invalid, kind, disabled }: {
  value: unknown; onChange: (v: unknown) => void; invalid: boolean;
  kind: 'array' | 'object'; disabled?: boolean;
}) {
  const initial = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const [text, setText] = useState(initial);
  const [err, setErr] = useState<string | null>(null);

  const handle = (t: string) => {
    setText(t);
    if (t.trim() === '') { setErr(null); onChange(kind === 'array' ? [] : {}); return; }
    try { onChange(JSON.parse(t)); setErr(null); }
    catch { setErr('JSON 格式错误'); }
  };

  return (
    <div>
      <textarea
        rows={4} disabled={disabled}
        value={text}
        onChange={(e) => handle(e.target.value)}
        placeholder={kind === 'array' ? '["a", "b"]' : '{"key": "value"}'}
        className={
          'w-full font-mono text-xs px-2.5 py-1.5 border rounded outline-none resize-y ' +
          (err || invalid ? 'border-red-400 bg-red-50' : 'border-ink-200 focus:border-claude-orange') +
          ' disabled:bg-cream-100'
        }
      />
      {err && <div className="text-[11px] text-red-600 mt-0.5">{err}</div>}
    </div>
  );
}

// ─── 边面板 ───
function EdgePanel({ edge, allNodes, inputsKeys, schemaByType, readOnly }: {
  edge: CanvasEdge;
  allNodes: CanvasNode[];
  inputsKeys?: string[];
  schemaByType: Map<string, Record<string, ParamSpec>>;
  readOnly?: boolean;
}) {
  const patchEdge = useCanvasStore((s) => s.patchEdge);
  const deleteEdge = useCanvasStore((s) => s.deleteEdge);
  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-white rounded px-1.5 py-0.5 bg-ink-600">连线</span>
        {!readOnly && (
          <button
            type="button"
            onClick={() => deleteEdge(edge.id)}
            className="text-[11px] text-red-500 hover:text-red-700"
          >删除</button>
        )}
      </div>
      <div className="text-xs font-mono text-ink-400">{edge.source} → {edge.target}</div>
      <div>
        <label className="text-sm font-medium text-ink-700 block mb-1">when 守卫(可选)</label>
        <div className="text-[11px] text-ink-400 mb-1">
          仅当表达式为真时这条边生效. 示例:<span className="font-mono">{`${edge.source}.outputs.score >= 0.7`}</span>
        </div>
        <ExpressionEditor
          value={edge.when ?? ''}
          onChange={(v) => patchEdge(edge.id, { when: v.trim() ? v : undefined })}
          isTemplate={false}
          rows={2}
          nodes={allNodes}
          inputsKeys={inputsKeys ?? []}
          schemaByType={schemaByType}
          disabled={readOnly}
          placeholder="留空 = 总是生效"
          ariaLabel="边守卫表达式"
        />
      </div>
    </div>
  );
}

function DebugTab({ outputs }: { outputs: unknown }) {
  const text = outputs === undefined
    ? '尚无运行数据'
    : typeof outputs === 'string' ? outputs : JSON.stringify(outputs, null, 2);
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1.5">上次运行产出</div>
      <pre className="text-[11px] font-mono bg-ink-900 text-cream-100 rounded p-2.5 overflow-auto max-h-[360px] leading-relaxed">{text}</pre>
    </div>
  );
}

function EmptyHint() {
  return (
    <div className="p-4 text-[12px] text-ink-500 leading-relaxed space-y-2">
      <div className="font-medium text-ink-700">点选节点或边以编辑</div>
      <div>左侧目录:点击 / 拖入画布;</div>
      <div>从节点右侧圆点拖到另一节点完成连线;</div>
      <div>右键节点 → 标色 / 复制 / 从此重跑.</div>
      <div className="border-t border-cream-400 my-2 pt-2 text-[11px] text-ink-400">
        快捷键<br/>
        <span className="font-mono">Ctrl/⌘+Z</span> 撤销 · <span className="font-mono">⇧+Z</span> 重做<br/>
        <span className="font-mono">Ctrl/⌘+C / V / D</span> 复制 / 粘贴 / 直接复制<br/>
        <span className="font-mono">Delete</span> 删除选中 · <span className="font-mono">Esc</span> 取消选中<br/>
        <span className="font-mono">Ctrl/⌘+S</span> 保存 · <span className="font-mono">Ctrl/⌘+/</span> 聚焦搜索
      </div>
    </div>
  );
}
