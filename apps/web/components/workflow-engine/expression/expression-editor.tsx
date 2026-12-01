'use client';

/**
 * ExpressionEditor —— "Monaco-style" 单行/多行表达式编辑器.
 *
 * 真实的 Monaco 体量太大(>3MB), 我们手搓一个轻量替代:
 *   - 普通 textarea 文本输入
 *   - 同步绘制一个语法高亮覆盖层(只读 div, opacity 透明覆盖在 textarea 上)
 *   - 光标处弹出补全浮层, ↑↓ 选择, Enter / Tab 接受
 *   - 失焦或外层 onChange debouncer 节流上抛
 *
 * 与后端 expr 引擎对齐的高亮规则:
 *   - {{ … }}            紫色          模板插值边界
 *   - 函数名(后接 '(')   靛色          内置函数
 *   - 节点 id / scope key 橘色         标识符头部
 *   - 字符串字面量       绿色          单/双引号
 *   - 数字              青色
 *   - 运算符 ==/!=/&&/||/<=/>=  灰色
 */

import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import type { CanvasNode } from '@/lib/workflow-engine/canvas-store';
import {
  BUILTIN_FUNCTIONS, computeSuggestions, extractVarsKeys,
  type Suggestion,
} from './expression-autocomplete';

interface Props {
  value: string;
  onChange: (next: string) => void;
  /** true => 表达式可能含 {{ }} 模板; false => 整段都是裸表达式(branch.when 用) */
  isTemplate?: boolean;
  placeholder?: string;
  rows?: number;
  /** 上下文 —— 用于补全 */
  nodes?: CanvasNode[];
  inputsKeys?: string[];
  /** 节点类型 → paramsSchema(尽力补全 outputs/params 字段) */
  schemaByType?: Map<string, Record<string, { type?: string; description?: string }>>;
  /** 行内/单行模式(table cell 风格), 不显示行号 */
  inline?: boolean;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

const FN_NAMES = new Set(BUILTIN_FUNCTIONS.map((f) => f.display.split('(')[0]));
const SCOPE_NAMES = new Set(['inputs', 'vars', 'run']);

export function ExpressionEditor({
  value, onChange, isTemplate = true, placeholder, rows = 2,
  nodes = [], inputsKeys = [], schemaByType, inline, disabled, className, ariaLabel,
}: Props) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);

  // 派生 vars keys
  const varsKeys = useMemo(() => extractVarsKeys(nodes), [nodes]);

  const { token, suggestions } = useMemo(() => computeSuggestions({
    text: value, cursor, isTemplate, nodes, inputsKeys, varsKeys, schemaByType,
  }), [value, cursor, isTemplate, nodes, inputsKeys, varsKeys, schemaByType]);

  // 同步 overlay 高亮
  const html = useMemo(() => renderHighlight(value, nodes, isTemplate), [value, nodes, isTemplate]);

  // 同步滚动
  useLayoutEffect(() => {
    const ta = taRef.current; const ov = overlayRef.current;
    if (!ta || !ov) return;
    const sync = () => {
      ov.scrollTop = ta.scrollTop;
      ov.scrollLeft = ta.scrollLeft;
    };
    ta.addEventListener('scroll', sync);
    return () => ta.removeEventListener('scroll', sync);
  }, []);

  const updateCursor = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    setCursor(ta.selectionStart);
  }, []);

  const accept = useCallback((s: Suggestion) => {
    if (!token || disabled) return;
    const text = value;
    const head = text.slice(0, token.start);
    const tail = text.slice(taRef.current?.selectionEnd ?? cursor);
    // 函数 snippet 把 ${name} 替换成空, 让光标停在第一个空槽
    const cleanInsert = s.insertText.replace(/\$\{[^}]*\}/g, '');
    const insertedFnArgPos = s.kind === 'fn' ? s.insertText.indexOf('(') + 1 : -1;
    const next = head + cleanInsert + tail;
    onChange(next);
    setOpen(false);
    setHighlighted(0);
    // 把光标移到合适位置
    queueMicrotask(() => {
      const ta = taRef.current; if (!ta) return;
      const newCursor = head.length + (insertedFnArgPos > 0 ? insertedFnArgPos : cleanInsert.length);
      ta.focus();
      ta.setSelectionRange(newCursor, newCursor);
      setCursor(newCursor);
    });
  }, [token, value, cursor, onChange, disabled]);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    if (open && suggestions.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setHighlighted((i) => (i + 1) % suggestions.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setHighlighted((i) => (i - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); accept(suggestions[highlighted]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
    }
    // Ctrl/⌘+Space 强制打开
    if ((e.ctrlKey || e.metaKey) && e.key === ' ') {
      e.preventDefault();
      setOpen(true);
    }
  }, [open, suggestions, highlighted, accept, disabled]);

  const onInput = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onChange(e.target.value);
    setCursor(e.target.selectionStart);
    // 任意输入即打开建议
    setOpen(true);
    setHighlighted(0);
  }, [onChange]);

  // 失焦时关闭浮层(给点延迟让 click 接受)
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (blurTimer.current) clearTimeout(blurTimer.current); }, []);

  const boxCls = (
    'relative w-full font-mono text-[12.5px] leading-[1.45rem] ' +
    (inline ? '' : 'min-h-[44px] ') +
    (className ?? '')
  );

  return (
    <div className={boxCls}>
      <div
        ref={overlayRef}
        aria-hidden
        className={
          'absolute inset-0 px-2.5 py-1.5 overflow-hidden whitespace-pre-wrap break-words pointer-events-none ' +
          'rounded border border-transparent'
        }
        style={{ color: 'transparent' }}
      >
        <span
          dangerouslySetInnerHTML={{ __html: html + '​' }}
          style={{ color: 'inherit' }}
        />
      </div>
      <textarea
        ref={taRef}
        rows={inline ? 1 : rows}
        value={value}
        onChange={onInput}
        onKeyDown={onKeyDown}
        onKeyUp={updateCursor}
        onClick={updateCursor}
        onSelect={updateCursor}
        onFocus={() => setOpen(true)}
        onBlur={() => { blurTimer.current = setTimeout(() => setOpen(false), 150); }}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className={
          'relative w-full bg-transparent caret-claude-orange text-ink-800 ' +
          'border border-ink-200 rounded px-2.5 py-1.5 outline-none focus:border-claude-orange focus:shadow-ringClaude ' +
          'disabled:bg-cream-100 disabled:text-ink-400 ' +
          'resize-y font-mono text-[12.5px] leading-[1.45rem]'
        }
        style={{ color: 'rgb(var(--fg))' }}
      />
      {open && suggestions.length > 0 && (
        <div
          role="listbox"
          className="absolute z-50 left-0 top-full mt-1 min-w-[220px] max-w-[320px] bg-white border border-cream-400 rounded-md shadow-card overflow-hidden"
        >
          {suggestions.map((s, i) => (
            <button
              type="button"
              key={s.display + i}
              role="option"
              aria-selected={i === highlighted}
              onMouseDown={(e) => { e.preventDefault(); accept(s); }}
              onMouseEnter={() => setHighlighted(i)}
              className={
                'w-full text-left text-[12px] px-2.5 py-1.5 flex items-center gap-2 ' +
                (i === highlighted ? 'bg-cream-100' : 'hover:bg-cream-50')
              }
            >
              <KindBadge kind={s.kind} />
              <span className="font-mono flex-1 truncate">{s.display}</span>
              {s.detail && <span className="text-[10px] text-ink-400 truncate">{s.detail}</span>}
            </button>
          ))}
          <div className="text-[10px] text-ink-400 px-2 py-1 border-t border-cream-400 bg-cream-50">
            ↑↓ 选择 · ↵/Tab 接受 · Esc 关闭 · Ctrl/⌘+Space 重开
          </div>
        </div>
      )}
    </div>
  );
}

function KindBadge({ kind }: { kind: Suggestion['kind'] }) {
  const map: Record<Suggestion['kind'], { label: string; cls: string }> = {
    node:    { label: 'n', cls: 'bg-claude-100 text-claude-700' },
    field:   { label: 'f', cls: 'bg-cyan-100 text-cyan-700' },
    fn:      { label: 'fn', cls: 'bg-violet-100 text-violet-700' },
    special: { label: '$', cls: 'bg-amber-100 text-amber-700' },
    op:      { label: 'o', cls: 'bg-ink-100 text-ink-600' },
    literal: { label: '"', cls: 'bg-emerald-100 text-emerald-700' },
  };
  const m = map[kind];
  return (
    <span className={'inline-block min-w-[18px] text-center text-[10px] font-mono rounded px-1 ' + m.cls}>
      {m.label}
    </span>
  );
}

// ─── 高亮 ───
// 字符级 escape 避免注入
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function renderHighlight(text: string, nodes: CanvasNode[], isTemplate: boolean): string {
  const idents = new Set(nodes.filter((n) => n.type !== 'sticky').map((n) => n.id));
  if (!isTemplate) {
    return highlightExprSegment(text, idents);
  }
  // template 模式:外面是裸文本, 里面 {{…}} 才高亮
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{{', i);
    if (open === -1) { out.push(escapeHtml(text.slice(i))); break; }
    if (open > i) out.push(escapeHtml(text.slice(i, open)));
    const close = text.indexOf('}}', open + 2);
    if (close === -1) {
      out.push(`<span style="color:var(--chart-1)">${escapeHtml(text.slice(open))}</span>`);
      break;
    }
    out.push(`<span style="color:var(--chart-1)">{{</span>`);
    out.push(highlightExprSegment(text.slice(open + 2, close), idents));
    out.push(`<span style="color:var(--chart-1)">}}</span>`);
    i = close + 2;
  }
  return out.join('');
}

function highlightExprSegment(text: string, idents: Set<string>): string {
  // 简单 token 扫描:字符串 / 数字 / ident / 运算符 / 其他
  const out: string[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    // 字符串字面量
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      while (j < n && text[j] !== q) {
        if (text[j] === '\\' && j + 1 < n) j += 2;
        else j++;
      }
      j = Math.min(j + 1, n);
      out.push(`<span style="color:var(--chart-2)">${escapeHtml(text.slice(i, j))}</span>`);
      i = j;
      continue;
    }
    // 数字
    if (/\d/.test(ch)) {
      let j = i;
      while (j < n && /[\d._]/.test(text[j])) j++;
      out.push(`<span style="color:var(--chart-4)">${escapeHtml(text.slice(i, j))}</span>`);
      i = j;
      continue;
    }
    // 标识符链 a.b.c
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_.]/.test(text[j])) j++;
      const ident = text.slice(i, j);
      const head = ident.split('.')[0];
      const isFn = j < n && text[j] === '(' && FN_NAMES.has(head);
      let color = 'rgb(var(--fg))';
      if (isFn) color = 'var(--chart-1)';
      else if (idents.has(head)) color = 'var(--chart-2)';
      else if (SCOPE_NAMES.has(head)) color = 'var(--chart-3)';
      out.push(`<span style="color:${color}">${escapeHtml(ident)}</span>`);
      i = j;
      continue;
    }
    // 运算符 == != >= <= && || ! > < + - * / %
    if ('!=<>+-*/%&|'.includes(ch)) {
      let j = i + 1;
      while (j < n && '!=<>+-*/%&|'.includes(text[j])) j++;
      out.push(`<span style="color:rgb(var(--fg-muted))">${escapeHtml(text.slice(i, j))}</span>`);
      i = j;
      continue;
    }
    // 其它字符直接输出
    out.push(escapeHtml(ch));
    i++;
  }
  return out.join('');
}
