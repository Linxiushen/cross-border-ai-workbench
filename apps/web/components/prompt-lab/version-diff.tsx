'use client';

import { useMemo } from 'react';

/**
 * VersionDiff —— 两个 PromptVersion 的并排行级 diff
 *
 * 没有引入 diff 库 —— 我们在后端跑 LCS 后把 hunks 算好直接发下来。
 * 这里负责：
 *   1) 把 hunks 拆成左右两列（del 只占左、add 只占右、equal 两边都占）
 *   2) 用颜色标 added/removed/unchanged
 *   3) 显示行号 + 字符 delta
 *
 * 如果后端没传 hunks（旧响应或前端 fallback），就退化成本地朴素 line-by-line 对比。
 */

export type DiffHunk = {
  type: 'equal' | 'del' | 'add';
  left: number | null;
  right: number | null;
  text: string;
};

export type DiffStats = {
  added: number;
  removed: number;
  unchanged: number;
  lengthBefore: number;
  lengthAfter: number;
  deltaChars: number;
};

export interface VersionDiffProps {
  from: { version: number; content: string; createdAt?: string };
  to: { version: number; content: string; createdAt?: string };
  hunks?: DiffHunk[];
  stats?: DiffStats;
}

type Row =
  | { kind: 'equal'; leftNo: number; rightNo: number; text: string }
  | { kind: 'change'; leftNo: number | null; rightNo: number | null; leftText: string; rightText: string };

function bucketHunksToRows(hunks: DiffHunk[]): Row[] {
  // Pair adjacent del/add hunks into a single "change" row so users can see
  // the swap side-by-side. Bare dels / adds become rows with the empty half.
  const rows: Row[] = [];
  let i = 0;
  while (i < hunks.length) {
    const h = hunks[i];
    if (h.type === 'equal') {
      rows.push({ kind: 'equal', leftNo: h.left ?? 0, rightNo: h.right ?? 0, text: h.text });
      i++;
      continue;
    }
    // Collect a run of consecutive non-equal hunks (del+add interleaved).
    const dels: DiffHunk[] = [];
    const adds: DiffHunk[] = [];
    while (i < hunks.length && hunks[i].type !== 'equal') {
      if (hunks[i].type === 'del') dels.push(hunks[i]);
      else adds.push(hunks[i]);
      i++;
    }
    const len = Math.max(dels.length, adds.length);
    for (let k = 0; k < len; k++) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        kind: 'change',
        leftNo: d?.left ?? null,
        rightNo: a?.right ?? null,
        leftText: d?.text ?? '',
        rightText: a?.text ?? '',
      });
    }
  }
  return rows;
}

function fallbackHunks(a: string, b: string): DiffHunk[] {
  // Cheap fallback: zip lines, mark equal if identical otherwise emit a paired
  // del+add. Good enough when server didn't compute hunks for us.
  const al = a.split('\n');
  const bl = b.split('\n');
  const max = Math.max(al.length, bl.length);
  const out: DiffHunk[] = [];
  for (let i = 0; i < max; i++) {
    const la = al[i];
    const lb = bl[i];
    if (la === undefined) out.push({ type: 'add', left: null, right: i + 1, text: lb! });
    else if (lb === undefined) out.push({ type: 'del', left: i + 1, right: null, text: la });
    else if (la === lb) out.push({ type: 'equal', left: i + 1, right: i + 1, text: la });
    else {
      out.push({ type: 'del', left: i + 1, right: null, text: la });
      out.push({ type: 'add', left: null, right: i + 1, text: lb });
    }
  }
  return out;
}

export function VersionDiff(props: VersionDiffProps) {
  const hunks = useMemo<DiffHunk[]>(
    () => (props.hunks && props.hunks.length > 0 ? props.hunks : fallbackHunks(props.from.content, props.to.content)),
    [props.hunks, props.from.content, props.to.content],
  );

  const rows = useMemo(() => bucketHunksToRows(hunks), [hunks]);

  const stats = useMemo<DiffStats>(() => {
    if (props.stats) return props.stats;
    let added = 0;
    let removed = 0;
    let unchanged = 0;
    for (const h of hunks) {
      if (h.type === 'add') added++;
      else if (h.type === 'del') removed++;
      else unchanged++;
    }
    return {
      added,
      removed,
      unchanged,
      lengthBefore: props.from.content.length,
      lengthAfter: props.to.content.length,
      deltaChars: props.to.content.length - props.from.content.length,
    };
  }, [props.stats, hunks, props.from.content, props.to.content]);

  return (
    <div className="border border-cream-400 rounded-xl overflow-hidden bg-white">
      {/* header */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-cream-100 border-b border-cream-400">
        <div className="flex items-center gap-3 text-xs">
          <span className="text-ink-700 font-medium">
            v{props.from.version} → v{props.to.version}
          </span>
          <span className="text-ink-300">·</span>
          <span className="inline-flex items-center gap-1 text-emerald-700">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            +{stats.added}
          </span>
          <span className="inline-flex items-center gap-1 text-rose-700">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
            −{stats.removed}
          </span>
          <span className="text-ink-400">
            {stats.deltaChars >= 0 ? '+' : ''}
            {stats.deltaChars} chars
          </span>
        </div>
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">
          Side-by-side
        </div>
      </div>

      {/* column headers */}
      <div className="grid grid-cols-2 divide-x divide-cream-200 text-xs">
        <div className="bg-rose-50 px-3 py-1.5 text-[10px] uppercase tracking-eyebrow text-rose-700 font-medium">
          From · v{props.from.version}
        </div>
        <div className="bg-emerald-50 px-3 py-1.5 text-[10px] uppercase tracking-eyebrow text-emerald-700 font-medium">
          To · v{props.to.version}
        </div>
      </div>

      {/* two-column body */}
      <DiffRows rows={rows} />
    </div>
  );
}

/**
 * 渲染两列对齐：每个 row 同时出渲左+右；equal 两侧文本相同；change 两侧不同。
 * 把"先渲一列再渲另一列"改成"逐行同时渲两 cell"是为了避免 grid 错位。
 */
function DiffRows({ rows }: { rows: Row[] }) {
  return (
    <div className="grid grid-cols-2 divide-x divide-cream-200 text-xs font-mono leading-relaxed max-h-[60vh] overflow-auto">
      {rows.map((row, idx) => {
        if (row.kind === 'equal') {
          return (
            <Equal key={`p-${idx}`} no={row.leftNo} text={row.text} />
          );
        }
        return (
          <ChangeRow
            key={`c-${idx}`}
            leftNo={row.leftNo}
            rightNo={row.rightNo}
            leftText={row.leftText}
            rightText={row.rightText}
          />
        );
      })}
    </div>
  );
}

function Equal({ no, text }: { no: number; text: string }) {
  return (
    <>
      <Cell tone="equal" no={no} text={text} />
      <Cell tone="equal" no={no} text={text} />
    </>
  );
}

function ChangeRow({
  leftNo,
  rightNo,
  leftText,
  rightText,
}: {
  leftNo: number | null;
  rightNo: number | null;
  leftText: string;
  rightText: string;
}) {
  // When both sides have content for the same row, fall through to word-level
  // diffing so the user can spot the exact tokens that changed instead of
  // re-reading the whole line. Pure adds / pure dels skip this (no opponent).
  const wordDiff =
    leftText && rightText ? computeWordDiff(leftText, rightText) : null;
  return (
    <>
      <Cell
        tone={leftText ? 'del' : 'empty'}
        no={leftNo}
        text={leftText}
        tokens={wordDiff?.left}
      />
      <Cell
        tone={rightText ? 'add' : 'empty'}
        no={rightNo}
        text={rightText}
        tokens={wordDiff?.right}
      />
    </>
  );
}

type WordToken = { text: string; changed: boolean };

/**
 * Token-level diff between two strings using the LCS of word tokens
 * (whitespace-preserved). Returns highlighted token streams for the left
 * (removed) and right (added) line — changed tokens get a strong tint, the
 * unchanged words stay neutral.
 */
function computeWordDiff(a: string, b: string): { left: WordToken[]; right: WordToken[] } {
  const split = (s: string) => s.split(/(\s+)/).filter((t) => t.length > 0);
  const al = split(a);
  const bl = split(b);
  const n = al.length;
  const m = bl.length;
  if (n === 0 || m === 0) {
    return {
      left: al.map((t) => ({ text: t, changed: true })),
      right: bl.map((t) => ({ text: t, changed: true })),
    };
  }
  // Standard LCS — cheap on per-line token counts.
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (al[i - 1] === bl[j - 1]) lcs[i][j] = lcs[i - 1][j - 1] + 1;
      else lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1]);
    }
  }
  const left: WordToken[] = [];
  const right: WordToken[] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (al[i - 1] === bl[j - 1]) {
      left.unshift({ text: al[i - 1], changed: false });
      right.unshift({ text: bl[j - 1], changed: false });
      i--; j--;
    } else if (lcs[i - 1][j] >= lcs[i][j - 1]) {
      left.unshift({ text: al[i - 1], changed: true });
      i--;
    } else {
      right.unshift({ text: bl[j - 1], changed: true });
      j--;
    }
  }
  while (i > 0) { left.unshift({ text: al[i - 1], changed: true }); i--; }
  while (j > 0) { right.unshift({ text: bl[j - 1], changed: true }); j--; }
  return { left, right };
}

function Cell({
  tone,
  no,
  text,
  tokens,
}: {
  tone: 'equal' | 'add' | 'del' | 'empty';
  no: number | null;
  text: string;
  tokens?: WordToken[];
}) {
  const bg =
    tone === 'add'
      ? 'bg-emerald-50/60'
      : tone === 'del'
        ? 'bg-rose-50/60'
        : tone === 'empty'
          ? 'bg-cream-50'
          : 'bg-white';
  const sign = tone === 'add' ? '+' : tone === 'del' ? '−' : tone === 'empty' ? ' ' : ' ';
  const signColor =
    tone === 'add' ? 'text-emerald-600' : tone === 'del' ? 'text-rose-600' : 'text-ink-300';
  const wordHi =
    tone === 'add'
      ? 'bg-emerald-200/80 text-emerald-900 rounded-sm px-0.5'
      : tone === 'del'
        ? 'bg-rose-200/80 text-rose-900 line-through decoration-rose-400/70 rounded-sm px-0.5'
        : '';
  return (
    <div className={`flex ${bg}`}>
      <span className="w-10 shrink-0 px-2 py-1 text-right text-ink-300 tabular-nums select-none border-r border-cream-200 text-[10px]">
        {no ?? ''}
      </span>
      <span className={`w-4 shrink-0 text-center py-1 ${signColor} select-none`}>{sign}</span>
      <span className="flex-1 px-2 py-1 whitespace-pre-wrap break-words text-ink-800">
        {tokens && tokens.length > 0
          ? tokens.map((t, k) =>
              t.changed ? (
                <span key={k} className={wordHi}>
                  {t.text}
                </span>
              ) : (
                <span key={k}>{t.text}</span>
              ),
            )
          : text || (tone === 'empty' ? '' : ' ')}
      </span>
    </div>
  );
}

export default VersionDiff;
