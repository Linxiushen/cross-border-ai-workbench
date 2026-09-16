'use client';

import { useMemo, useState } from 'react';

/**
 * playground-extras — supporting widgets for the /tool-catalog invoke dialog
 *
 * Houses:
 *   - JsonTree: collapsible recursive JSON viewer with copy-path affordance
 *   - SchemaDocPanel: side-by-side OpenAPI/JSON-Schema doc renderer
 *   - StatusBadge: 2xx/4xx/5xx color-coded HTTP status pill
 *   - History helpers (localStorage backed) + Preset helpers
 *
 * All persistence uses localStorage so it stays client-only; tokens are NEVER
 * persisted (curl copies bake in the *current* session token but presets do not).
 */

/* ───────────── JSON tree ───────────── */

export function JsonTree({ data, root = true }: { data: unknown; root?: boolean }) {
  return (
    <div className={root ? 'font-mono text-xs text-ink-800 leading-relaxed' : ''}>
      <Node value={data} depth={0} />
    </div>
  );
}

function Node({ value, depth, label }: { value: unknown; depth: number; label?: string }) {
  const [open, setOpen] = useState(depth < 2);
  const isArr = Array.isArray(value);
  const isObj = !isArr && value !== null && typeof value === 'object';

  if (!isArr && !isObj) {
    return (
      <div className="flex items-baseline gap-1.5 py-0.5">
        {label !== undefined && <Label label={label} />}
        <Leaf v={value} />
      </div>
    );
  }

  const entries = isArr
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const count = entries.length;
  const openCh = isArr ? '[' : '{';
  const closeCh = isArr ? ']' : '}';

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-baseline gap-1.5 hover:bg-cream-100 rounded px-1 -mx-1"
      >
        <span aria-hidden className="text-ink-400 w-3 inline-block text-[10px]">
          {open ? 'v' : '>'}
        </span>
        {label !== undefined && <Label label={label} />}
        <span className="text-ink-500">
          {openCh}
          {open ? '' : ` ${count} `}
          {open ? '' : closeCh}
        </span>
        {!open && <span className="text-ink-400 text-[10px]">{count} {isArr ? 'items' : 'keys'}</span>}
      </button>
      {open && (
        <div className="ml-4 border-l border-cream-300 pl-3">
          {entries.map(([k, v]) => (
            <Node key={k} value={v} depth={depth + 1} label={k} />
          ))}
          <div className="text-ink-500">{closeCh}</div>
        </div>
      )}
    </div>
  );
}

function Label({ label }: { label: string }) {
  return (
    <span className="text-claude-700">
      "{label}"<span className="text-ink-400">:</span>
    </span>
  );
}

function Leaf({ v }: { v: unknown }) {
  if (v === null) return <span className="text-ink-400">null</span>;
  if (typeof v === 'string') return <span className="text-emerald-700 break-all">"{v}"</span>;
  if (typeof v === 'number') return <span className="text-amber-700 tabular-nums">{v}</span>;
  if (typeof v === 'boolean') return <span className="text-claude-orange">{String(v)}</span>;
  return <span className="text-ink-600">{String(v)}</span>;
}

/* ───────────── status badge ───────────── */

export function StatusBadge({ status }: { status: number }) {
  const tone =
    status >= 500 ? 'bg-red-50 text-red-700 border-red-200'
    : status >= 400 ? 'bg-amber-50 text-amber-700 border-amber-200'
    : status >= 200 ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : 'bg-cream-200 text-ink-600 border-cream-400';
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium tabular-nums ${tone}`}
    >
      {status}
    </span>
  );
}

/* ───────────── schema docs panel ───────────── */

export function SchemaDocPanel({ schema }: { schema: any }) {
  const properties: Record<string, any> = useMemo(
    () => (schema?.properties && typeof schema.properties === 'object' ? schema.properties : {}),
    [schema],
  );
  const required: string[] = useMemo(
    () => (Array.isArray(schema?.required) ? schema.required : []),
    [schema],
  );
  const keys = Object.keys(properties);

  if (keys.length === 0) {
    return <div className="text-[11px] text-ink-400 italic">No documented fields.</div>;
  }

  return (
    <dl className="space-y-3 text-xs">
      {keys.map((k) => {
        const p = properties[k] ?? {};
        return (
          <div key={k} className="pb-2 border-b border-cream-200 last:border-0">
            <dt className="flex flex-wrap items-baseline gap-1.5">
              <code className="font-mono text-[11px] text-ink-900">{k}</code>
              <span className="text-[10px] text-ink-400">
                {p.type ?? 'any'}
                {p.format ? `<${p.format}>` : ''}
              </span>
              {required.includes(k) && (
                <span className="text-[10px] uppercase tracking-wider text-claude-orange font-medium">required</span>
              )}
              {Array.isArray(p.enum) && (
                <span className="text-[10px] text-ink-500">enum: {p.enum.length}</span>
              )}
            </dt>
            {p.description && (
              <dd className="text-[11px] text-ink-500 leading-relaxed mt-1">{p.description}</dd>
            )}
            {(p.minimum != null || p.maximum != null || p.maxLength != null) && (
              <dd className="text-[10px] text-ink-400 mt-1 font-mono">
                {p.minimum != null && <>min: {p.minimum} </>}
                {p.maximum != null && <>max: {p.maximum} </>}
                {p.maxLength != null && <>maxLen: {p.maxLength}</>}
              </dd>
            )}
            {p.default !== undefined && (
              <dd className="text-[10px] text-ink-400 mt-1 font-mono break-all">
                default: {JSON.stringify(p.default)}
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}

/* ───────────── history + preset persistence ───────────── */

export interface HistoryEntry {
  ts: number;
  status: number;
  durationMs: number;
  input: Record<string, unknown>;
  ok: boolean;
}

const HIST_PREFIX = 'tcp.history.';
const PRESET_PREFIX = 'tcp.preset.';
const MAX_HISTORY = 100;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function safeLs(): Storage | null {
  if (typeof window === 'undefined') return null;
  try { return window.localStorage; } catch { return null; }
}

export function pushHistory(toolName: string, entry: HistoryEntry): void {
  const ls = safeLs(); if (!ls) return;
  const key = HIST_PREFIX + toolName;
  let arr: HistoryEntry[] = [];
  try { arr = JSON.parse(ls.getItem(key) ?? '[]'); } catch { arr = []; }
  arr.unshift(entry);
  if (arr.length > MAX_HISTORY) arr = arr.slice(0, MAX_HISTORY);
  try { ls.setItem(key, JSON.stringify(arr)); } catch { /* quota — ignore */ }
}

export function readHistory(toolName: string): HistoryEntry[] {
  const ls = safeLs(); if (!ls) return [];
  try { return JSON.parse(ls.getItem(HIST_PREFIX + toolName) ?? '[]'); } catch { return []; }
}

export function recentHistory(toolName: string, limit = 10): HistoryEntry[] {
  const cutoff = Date.now() - HOUR_MS;
  return readHistory(toolName).filter((h) => h.ts >= cutoff).slice(0, limit);
}

export function successRate24h(toolName: string): { rate: number; sample: number } {
  const cutoff = Date.now() - DAY_MS;
  const sample = readHistory(toolName).filter((h) => h.ts >= cutoff);
  if (sample.length === 0) return { rate: 0, sample: 0 };
  const ok = sample.filter((h) => h.ok).length;
  return { rate: ok / sample.length, sample: sample.length };
}

export interface Preset {
  id: string;
  name: string;
  input: Record<string, unknown>;
  createdAt: number;
}

export function readPresets(toolName: string): Preset[] {
  const ls = safeLs(); if (!ls) return [];
  try { return JSON.parse(ls.getItem(PRESET_PREFIX + toolName) ?? '[]'); } catch { return []; }
}

export function savePreset(toolName: string, name: string, input: Record<string, unknown>): Preset {
  const ls = safeLs();
  const preset: Preset = {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || `Preset ${new Date().toLocaleTimeString()}`,
    input,
    createdAt: Date.now(),
  };
  if (ls) {
    const cur = readPresets(toolName);
    const next = [preset, ...cur].slice(0, 30);
    try { ls.setItem(PRESET_PREFIX + toolName, JSON.stringify(next)); } catch { /* ignore */ }
  }
  return preset;
}

export function deletePreset(toolName: string, id: string): void {
  const ls = safeLs(); if (!ls) return;
  const next = readPresets(toolName).filter((p) => p.id !== id);
  try { ls.setItem(PRESET_PREFIX + toolName, JSON.stringify(next)); } catch { /* ignore */ }
}

/* ───────────── cURL builder + share link ───────────── */

function shQuote(s: string): string {
  // POSIX-safe single quote: 'foo'\''bar' style
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function buildCurl(opts: {
  origin: string;
  toolName: string;
  input: Record<string, unknown>;
  token: string | null;
  redact?: boolean;
}): string {
  const { origin, toolName, input, token, redact } = opts;
  const url = `${origin}/api/v1/tools/invoke`;
  const body = JSON.stringify({ name: toolName, input });
  const authVal = token ? (redact ? 'Bearer <REDACTED>' : `Bearer ${token}`) : null;
  const lines = [`curl -X POST ${shQuote(url)} \\`];
  lines.push(`  -H ${shQuote('Content-Type: application/json')} \\`);
  if (authVal) lines.push(`  -H ${shQuote(`Authorization: ${authVal}`)} \\`);
  lines.push(`  -d ${shQuote(body)}`);
  return lines.join('\n');
}

export function buildShareLink(opts: {
  origin: string;
  pathname: string;
  toolName: string;
  input: Record<string, unknown>;
}): string {
  const { origin, pathname, toolName, input } = opts;
  const json = JSON.stringify(input ?? {});
  // base64url without padding so it survives URL params cleanly
  let b64: string;
  try {
    b64 = typeof window !== 'undefined'
      ? window.btoa(unescape(encodeURIComponent(json)))
      : Buffer.from(json, 'utf8').toString('base64');
  } catch {
    b64 = '';
  }
  const safe = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${origin}${pathname}?tool=${encodeURIComponent(toolName)}&input=${safe}`;
}

export function decodeSharedInput(b64url: string | null): Record<string, unknown> | null {
  if (!b64url) return null;
  try {
    const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
    const json = typeof window !== 'undefined'
      ? decodeURIComponent(escape(window.atob(b64)))
      : Buffer.from(b64, 'base64').toString('utf8');
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
