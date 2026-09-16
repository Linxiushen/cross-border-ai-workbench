/**
 * Plain-text (.txt) exporter — strip the most common markdown syntax,
 * collapse tables to tab-separated rows, and ship a UTF-8 Blob.
 *
 * This is intentionally a light strip — it favours readability over
 * round-trip fidelity. Code fence contents are preserved verbatim
 * (minus the fence markers).
 */

import { buildFilename } from './filename';

export function markdownToPlainText(md: string): string {
  let out = md;

  // Strip fenced code-block markers but keep contents.
  out = out.replace(/^```[^\n]*\n([\s\S]*?)\n```$/gm, '$1');

  // Inline code: `x` → x
  out = out.replace(/`([^`]+)`/g, '$1');

  // Images: ![alt](url) → alt
  out = out.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');

  // Links: [text](url) → text
  out = out.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Bold + italic: **x** / __x__ / *x* / _x_
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
  out = out.replace(/__([^_]+)__/g, '$1');
  out = out.replace(/(^|\W)\*([^*\n]+)\*/g, '$1$2');
  out = out.replace(/(^|\W)_([^_\n]+)_/g, '$1$2');

  // Strikethrough: ~~x~~ → x
  out = out.replace(/~~([^~]+)~~/g, '$1');

  // Headings: leading #'s
  out = out.replace(/^#{1,6}\s+/gm, '');

  // Blockquote markers
  out = out.replace(/^\s*>\s?/gm, '');

  // Horizontal rules → blank line
  out = out.replace(/^\s*([-*_])\1{2,}\s*$/gm, '');

  // Lists: turn `- `, `* `, `+ ` into `• ` and `1.` etc. stay numeric.
  out = out.replace(/^(\s*)[-*+]\s+/gm, '$1• ');

  // Tables: collapse `| a | b |` rows to tab-separated, drop separator rows.
  out = out
    .split('\n')
    .filter((line) => !/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line))
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        return trimmed
          .slice(1, -1)
          .split('|')
          .map((c) => c.trim())
          .join('\t');
      }
      return line;
    })
    .join('\n');

  // Collapse 3+ blank lines to 2
  out = out.replace(/\n{3,}/g, '\n\n');

  return out.trim() + '\n';
}

export async function exportText(text: string): Promise<void> {
  const { saveAs } = await import('file-saver');
  const plain = markdownToPlainText(text);
  const blob = new Blob([plain], { type: 'text/plain;charset=utf-8' });
  saveAs(blob, buildFilename(text, 'txt'));
}
