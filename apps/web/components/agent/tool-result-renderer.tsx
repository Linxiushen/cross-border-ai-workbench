'use client';

import React from 'react';
import { ArtifactCard } from '@/components/agent/artifact-card';
import { DataProvenanceBadge } from '@/components/ui/data-provenance-badge';
import {
  type Provenance,
  extractProvenance,
  isUntrustedProvenance,
} from '@/lib/provenance';

/**
 * <ToolResultRenderer>
 *
 * Renders a generic JSON tool_result that came back from the agent runtime.
 * The runtime is being upgraded (Stream B) to wrap every tool_result in:
 *   { ok, data, provenance: {...}, error? }
 *
 * This renderer:
 *   1. Reads `.provenance` (or extracts it heuristically) and surfaces a badge.
 *   2. Hides numbers behind a "⚠ 合成数据" overlay when source='synthetic'
 *      — even if the LLM later quotes them in text, the structured card makes
 *      the synthetic origin loud.
 *   3. Drops to a compact <details>/<pre> view for unknown shapes so we don't
 *      explode on schema drift.
 *
 * Used by both agent-chat artifact rendering and the report-exporter preview
 * pane.
 */

export interface ToolResultRendererProps {
  toolName?: string;
  /** Raw tool_result content (object or string). */
  payload: unknown;
  /** If you already have the parsed provenance, pass it in directly. */
  provenance?: Provenance | null;
  /** Compact mode for inline / drawer use. */
  dense?: boolean;
  className?: string;
}

export function ToolResultRenderer(props: ToolResultRendererProps) {
  const parsed = typeof props.payload === 'string'
    ? safeJson(props.payload)
    : props.payload;
  const provenance: Provenance | null =
    props.provenance !== undefined
      ? props.provenance
      : extractProvenance(parsed) ?? null;

  const data = unwrap(parsed);
  const untrusted = provenance ? isUntrustedProvenance(provenance.source) : false;

  return (
    <ArtifactCard
      title={`Tool result${props.toolName ? ` · ${props.toolName}` : ''}`}
      toolName={props.toolName}
      provenance={provenance}
      tone={untrusted ? 'warn' : 'neutral'}
      className={props.className}
    >
      {untrusted && (
        <div className="mb-3 px-3 py-2 rounded-lg bg-claude-50 border border-claude-200 text-[12px] text-claude-800 leading-relaxed">
          {provenance!.source === 'synthetic' ? (
            <>⚠ 以下数字为算法生成的占位示例，<strong>不反映真实市场</strong>，请勿作为决策依据。</>
          ) : (
            <>本块为演示数据。绑定真实 Amazon 账号后将自动替换为实时数据。</>
          )}
        </div>
      )}
      <DataPayloadView data={data} dense={props.dense} />
    </ArtifactCard>
  );
}

/* ──────────────────── helpers ──────────────────── */

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/**
 * If the payload is an envelope `{ ok, data, provenance }`, return `.data`.
 * Otherwise return the value unchanged.
 */
function unwrap(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input;
  const obj = input as Record<string, unknown>;
  // Envelope detection: has provenance OR has both ok and data keys
  if ('provenance' in obj && 'data' in obj) return obj.data;
  if ('ok' in obj && 'data' in obj) return obj.data;
  return input;
}

/* ──────────────────── view ──────────────────── */

function DataPayloadView({ data, dense }: { data: unknown; dense?: boolean }) {
  if (data == null) {
    return <div className="text-xs text-ink-400 italic">(no data)</div>;
  }
  // string → render as text
  if (typeof data === 'string') {
    return <div className="text-sm text-ink-700 whitespace-pre-wrap">{data}</div>;
  }
  // number / boolean → mono inline
  if (typeof data === 'number' || typeof data === 'boolean') {
    return <code className="text-sm font-mono text-ink-800">{String(data)}</code>;
  }
  // small array of primitives → bulleted list
  if (Array.isArray(data) && data.length <= 8 && data.every((x) => typeof x !== 'object')) {
    return (
      <ul className="text-sm text-ink-700 space-y-1 list-disc pl-5">
        {data.map((v, i) => (
          <li key={i}>{String(v)}</li>
        ))}
      </ul>
    );
  }
  // object / array → JSON, collapsed in dense mode
  const text = JSON.stringify(data, null, 2);
  if (dense) {
    return (
      <details className="text-xs">
        <summary className="cursor-pointer text-ink-500 hover:text-ink-800">
          展开 JSON · {text.length} 字符
        </summary>
        <pre className="mt-2 p-2 bg-cream-50 rounded font-mono text-[11px] text-ink-700 overflow-x-auto max-h-96">
          {text}
        </pre>
      </details>
    );
  }
  return (
    <pre className="p-2 bg-cream-50 rounded font-mono text-[11px] text-ink-700 overflow-x-auto max-h-96 whitespace-pre-wrap">
      {text}
    </pre>
  );
}

/* ──────────────────── inline mini-badge for agent-chat to import ──────────────────── */

/**
 * Tiny convenience export so agent-chat.tsx can paint a one-line badge next
 * to each tool name in the trace without importing the full renderer.
 */
export function InlineProvenanceBadgeFromPayload({ payload }: { payload: unknown }) {
  const p = extractProvenance(typeof payload === 'string' ? safeJson(payload) : payload);
  if (!p) return null;
  return <DataProvenanceBadge provenance={p} size="sm" />;
}
