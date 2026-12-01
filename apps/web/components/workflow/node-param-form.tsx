'use client';

/**
 * NodeParamForm —— 根据某个 action 的 paramsSchema 动态渲染参数表单。
 *
 * 字段类型映射:
 *   string  → 单行 / 多行输入(长字段如 prompt/goal/template 用 textarea)
 *   number/integer → number input
 *   boolean → 勾选
 *   array/object → JSON textarea(容错解析,失败保留原文不丢用户输入)
 *
 * 所有 string 字段都支持 {{node.outputs.x}} 模板,占位符里提示。
 */

import { useState } from 'react';

export interface ParamSpec {
  type?: string;
  required?: boolean;
  description?: string;
}

interface Props {
  schema: Record<string, ParamSpec>;
  value: Record<string, any>;
  onChange: (next: Record<string, any>) => void;
  /** 校验报告里针对该节点缺失的必填字段(高亮) */
  missing?: string[];
}

const LONG_TEXT_KEYS = new Set(['prompt', 'goal', 'system', 'template', 'instruction', 'context', 'rubric', 'body', 'content', 'condition', 'expr', 'predicate']);

export function NodeParamForm({ schema, value, onChange, missing = [] }: Props) {
  const entries = Object.entries(schema ?? {});
  if (entries.length === 0) {
    return <div className="text-xs text-ink-400 italic">该节点无参数</div>;
  }
  const set = (key: string, v: any) => onChange({ ...value, [key]: v });

  return (
    <div className="space-y-3">
      {entries.map(([key, spec]) => {
        const isMissing = missing.includes(key);
        return (
          <div key={key}>
            <label className="flex items-center gap-1.5 text-xs font-medium text-ink-700 mb-1">
              <span className="font-mono">{key}</span>
              {spec.required && <span className="text-red-500">*</span>}
              <span className="text-ink-400 font-normal">{spec.type ?? 'string'}</span>
            </label>
            {spec.description && <div className="text-[11px] text-ink-400 mb-1">{spec.description}</div>}
            <FieldInput
              fieldKey={key}
              spec={spec}
              value={value?.[key]}
              onChange={(v) => set(key, v)}
              invalid={isMissing}
            />
          </div>
        );
      })}
    </div>
  );
}

function FieldInput({ fieldKey, spec, value, onChange, invalid }: { fieldKey: string; spec: ParamSpec; value: any; onChange: (v: any) => void; invalid: boolean }) {
  const cls = `material-inset w-full rounded-xl border px-3 py-2 text-sm font-mono ${invalid ? 'border-red-400 bg-red-50' : 'border-transparent focus:border-claude-orange'} outline-none`;
  const type = spec.type ?? 'string';

  if (type === 'boolean') {
    return (
      <label className="inline-flex items-center gap-2 text-sm">
        <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} className="accent-claude-orange" />
        <span className="text-ink-600">{value ? 'true' : 'false'}</span>
      </label>
    );
  }
  if (type === 'number' || type === 'integer') {
    return (
      <input
        type="number"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        className={cls}
      />
    );
  }
  if (type === 'array' || type === 'object') {
    return <JsonField value={value} onChange={onChange} invalid={invalid} kind={type as 'array' | 'object'} />;
  }
  // string
  if (LONG_TEXT_KEYS.has(fieldKey)) {
    return (
      <textarea
        rows={3}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder="支持 {{节点id.outputs.字段}} 模板"
        className={cls + ' resize-y'}
      />
    );
  }
  return (
    <input
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      placeholder="支持 {{...}} 模板"
      className={cls}
    />
  );
}

/** array/object 字段:JSON 文本编辑,本地保留原始文本,解析成功才回写结构化值 */
function JsonField({ value, onChange, invalid, kind }: { value: any; onChange: (v: any) => void; invalid: boolean; kind: 'array' | 'object' }) {
  const initial = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const [text, setText] = useState(initial);
  const [err, setErr] = useState<string | null>(null);

  const handle = (t: string) => {
    setText(t);
    if (t.trim() === '') { setErr(null); onChange(kind === 'array' ? [] : {}); return; }
    try {
      const parsed = JSON.parse(t);
      setErr(null);
      onChange(parsed);
    } catch (e: any) {
      setErr('JSON 格式错误');
    }
  };

  return (
    <div>
      <textarea
        rows={4}
        value={text}
        onChange={(e) => handle(e.target.value)}
        placeholder={kind === 'array' ? '["a", "b"] 或 [{"name":"x"}]' : '{"key": "value"}'}
        className={`w-full border rounded px-2.5 py-1.5 text-xs font-mono resize-y outline-none ${err || invalid ? 'border-red-400 bg-red-50' : 'border-ink-200 focus:border-claude-orange'}`}
      />
      {err && <div className="text-[11px] text-red-500 mt-0.5">{err}</div>}
    </div>
  );
}
