/**
 * CSV (.csv) exporter — extract the FIRST GFM-style markdown table from `text`,
 * convert pipe rows to CSV, ship a UTF-8 Blob.
 *
 * If no table is found the export is skipped (caller should hide the option).
 */

import { buildFilename } from './filename';

const TABLE_RE =
  /^\|(.+)\|\s*\n\|[-:\s|]+\|\s*\n((?:\|.*\|\s*\n?)+)/m;

export function hasMarkdownTable(text: string): boolean {
  return TABLE_RE.test(text);
}

function escapeCsvCell(cell: string): string {
  const needsQuotes = /[",\n\r]/.test(cell);
  const escaped = cell.replace(/"/g, '""');
  return needsQuotes ? `"${escaped}"` : escaped;
}

function pipeRowToCells(row: string): string[] {
  // Strip leading/trailing pipes, then split on '|' that is NOT escaped.
  // Markdown allows escaping with '\|' so we honour it.
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

export function markdownTableToCsv(text: string): string | null {
  const m = text.match(TABLE_RE);
  if (!m) return null;
  const headerRow = `|${m[1]}|`;
  const bodyBlock = m[2];

  const rows: string[][] = [];
  rows.push(pipeRowToCells(headerRow));
  for (const line of bodyBlock.split('\n')) {
    if (!line.trim()) continue;
    rows.push(pipeRowToCells(line));
  }

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

export async function exportCsv(text: string): Promise<void> {
  const csv = markdownTableToCsv(text);
  if (!csv) return;
  const { saveAs } = await import('file-saver');
  // BOM helps Excel detect UTF-8.
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  saveAs(blob, buildFilename(text, 'csv'));
}
