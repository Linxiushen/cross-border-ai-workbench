'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * SchemaForm — JSON-schema 驱动的表单生成器
 *
 * 支持的子集（覆盖 MCPRegistry 内现有工具的全部 input_schema）:
 *   - type: object → 顶层
 *   - properties: { [k]: { type, description, enum, items, default, minimum, maximum, ... } }
 *   - required: [k...]
 *   - 字段 type 支持: string | integer | number | boolean | array (items.type=string) | object (raw JSON)
 *   - enum → select
 *   - array of strings → 多行/逗号分隔输入
 *   - object / unknown → raw JSON textarea
 *
 * 设计原则:
 *   - 不引入 react-hook-form / ajv 等重依赖 —— 调试器场景对 UX 严苛度低，简单实现 + JSON
 *     fallback 已经覆盖 90% 用例
 *   - onChange 给出 (value, isValid)；invalid 时父组件灰掉提交按钮
 *   - 所有字段 label = key + 必填星号 + description hint，与项目设计语言一致
 */

type JsonSchema = {
  type?: string;
  description?: string;
  enum?: any[];
  items?: any;
  default?: any;
  minimum?: number;
  maximum?: number;
  format?: string;
  maxLength?: number;
};

export interface SchemaFormProps {
  schema: any; // 顶层 input_schema (type === 'object')
  value: Record<string, unknown>;
  onChange: (v: Record<string, unknown>, valid: boolean) => void;
}

export function SchemaForm({ schema, value, onChange }: SchemaFormProps) {
  const properties: Record<string, JsonSchema> = useMemo(
    () => (schema?.properties && typeof schema.properties === 'object' ? schema.properties : {}),
    [schema],
  );
  const required: string[] = useMemo(
    () => (Array.isArray(schema?.required) ? schema.required : []),
    [schema],
  );

  // raw JSON entries (for object / unsupported fields) need their string repr cached
  // so user typing partial JSON doesn't clobber the typed buffer.
  const [rawBuffers, setRawBuffers] = useState<Record<string, string>>({});

  const update = useCallback(
    (k: string, v: unknown) => {
      const next = { ...value, [k]: v };
      // strip empty optionals so the controller's class-validator doesn't get noise
      if (v === '' || v === undefined || v === null) {
        if (!required.includes(k)) delete (next as any)[k];
      }
      const valid = validate(properties, required, next);
      onChange(next, valid);
    },
    [value, properties, required, onChange],
  );

  // initial defaults from schema (only run once per schema identity)
  useEffect(() => {
    const next = { ...value };
    let dirty = false;
    for (const [k, prop] of Object.entries(properties)) {
      if (next[k] === undefined && prop.default !== undefined) {
        next[k] = prop.default;
        dirty = true;
      }
    }
    if (dirty) onChange(next, validate(properties, required, next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema]);

  const keys = Object.keys(properties);
  if (keys.length === 0) {
    return (
      <div className="text-xs text-ink-400 italic">
        此工具无输入参数 —— 直接点击"运行"即可。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {keys.map((k) => {
        const prop = properties[k]!;
        const isReq = required.includes(k);
        return (
          <Field key={k} name={k} required={isReq} description={prop.description}>
            {renderInput({
              name: k,
              prop,
              value: value[k],
              rawBuffer: rawBuffers[k],
              onString: (v) => update(k, v),
              onInteger: (v) => update(k, v === '' ? undefined : Number.parseInt(v, 10)),
              onNumber: (v) => update(k, v === '' ? undefined : Number.parseFloat(v)),
              onBool: (v) => update(k, v),
              onStringArray: (v) => update(k, v),
              onRawJson: (text, parsed, ok) => {
                setRawBuffers((b) => ({ ...b, [k]: text }));
                if (ok) update(k, parsed);
              },
            })}
          </Field>
        );
      })}
    </div>
  );
}

function Field({
  name,
  required,
  description,
  children,
}: {
  name: string;
  required: boolean;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label className="block text-xs font-medium text-ink-700">
        <code className="text-[11px] font-mono text-ink-800">{name}</code>
        {required && <span className="ml-1 text-claude-orange">*</span>}
      </label>
      {children}
      {description && (
        <p className="text-[11px] text-ink-400 leading-relaxed">{description}</p>
      )}
    </div>
  );
}

function renderInput(args: {
  name: string;
  prop: JsonSchema;
  value: unknown;
  rawBuffer?: string;
  onString: (v: string) => void;
  onInteger: (v: string) => void;
  onNumber: (v: string) => void;
  onBool: (v: boolean) => void;
  onStringArray: (v: string[]) => void;
  onRawJson: (text: string, parsed: unknown, ok: boolean) => void;
}) {
  const { prop, value } = args;
  const baseCls =
    'w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-900 placeholder-ink-400 focus:outline-none focus:border-claude-500 focus:bg-white focus:shadow-ringClaude transition-all duration-150';

  // enum → select
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    return (
      <select
        className={baseCls}
        value={(value as string) ?? ''}
        onChange={(e) => args.onString(e.target.value)}
      >
        <option value="">— 选择 —</option>
        {prop.enum.map((opt) => (
          <option key={String(opt)} value={String(opt)}>
            {String(opt)}
          </option>
        ))}
      </select>
    );
  }

  switch (prop.type) {
    case 'string': {
      const isLong = (prop.maxLength ?? 0) > 200 || prop.format === 'textarea';
      if (isLong) {
        return (
          <textarea
            className={baseCls + ' font-mono text-xs'}
            rows={4}
            value={(value as string) ?? ''}
            onChange={(e) => args.onString(e.target.value)}
          />
        );
      }
      return (
        <input
          type="text"
          className={baseCls}
          value={(value as string) ?? ''}
          onChange={(e) => args.onString(e.target.value)}
        />
      );
    }
    case 'integer':
      return (
        <input
          type="number"
          step={1}
          min={prop.minimum}
          max={prop.maximum}
          className={baseCls}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => args.onInteger(e.target.value)}
        />
      );
    case 'number':
      return (
        <input
          type="number"
          step="any"
          min={prop.minimum}
          max={prop.maximum}
          className={baseCls}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => args.onNumber(e.target.value)}
        />
      );
    case 'boolean':
      return (
        <label className="inline-flex items-center gap-2 text-sm text-ink-700">
          <input
            type="checkbox"
            checked={!!value}
            onChange={(e) => args.onBool(e.target.checked)}
            className="rounded border-cream-400 text-claude-orange focus:ring-claude-300"
          />
          <span>{value ? 'true' : 'false'}</span>
        </label>
      );
    case 'array': {
      // 仅原生支持 items.type === 'string'；其他用 raw JSON
      const itemType = prop.items?.type;
      if (itemType === 'string') {
        const arr = Array.isArray(value) ? (value as string[]) : [];
        return (
          <textarea
            className={baseCls + ' font-mono text-xs'}
            rows={3}
            placeholder="每行一个，或用英文逗号分隔"
            value={arr.join('\n')}
            onChange={(e) => {
              const parts = e.target.value
                .split(/[\n,]/)
                .map((s) => s.trim())
                .filter(Boolean);
              args.onStringArray(parts);
            }}
          />
        );
      }
      // fall through to raw JSON
      return renderRaw(args, baseCls);
    }
    case 'object':
    default:
      return renderRaw(args, baseCls);
  }
}

function renderRaw(
  args: Parameters<typeof renderInput>[0],
  baseCls: string,
) {
  const buffer =
    args.rawBuffer !== undefined
      ? args.rawBuffer
      : args.value === undefined
        ? ''
        : JSON.stringify(args.value, null, 2);
  let parseErr: string | null = null;
  try {
    if (buffer.trim()) JSON.parse(buffer);
  } catch (e: any) {
    parseErr = e?.message ?? 'invalid JSON';
  }
  return (
    <>
      <textarea
        className={baseCls + ' font-mono text-xs'}
        rows={5}
        placeholder='{ "key": "value" }'
        value={buffer}
        onChange={(e) => {
          const text = e.target.value;
          let parsed: unknown = undefined;
          let ok = true;
          try {
            parsed = text.trim() ? JSON.parse(text) : undefined;
          } catch {
            ok = false;
          }
          args.onRawJson(text, parsed, ok);
        }}
      />
      {parseErr && (
        <p className="text-[11px] text-red-600 mt-0.5">JSON 解析失败：{parseErr}</p>
      )}
    </>
  );
}

/** Required + type basic sanity. We don't full-validate; the backend's class-validator does the heavy lifting. */
function validate(
  properties: Record<string, JsonSchema>,
  required: string[],
  value: Record<string, unknown>,
): boolean {
  for (const k of required) {
    const v = value[k];
    if (v === undefined || v === null) return false;
    if (typeof v === 'string' && v.trim() === '') return false;
    if (Array.isArray(v) && v.length === 0) return false;
  }
  // type sanity for present optionals
  for (const [k, prop] of Object.entries(properties)) {
    if (!(k in value)) continue;
    const v = value[k];
    if (prop.type === 'integer' && typeof v === 'number' && !Number.isInteger(v)) return false;
    if (prop.type === 'number' && v !== undefined && typeof v !== 'number') return false;
  }
  return true;
}
