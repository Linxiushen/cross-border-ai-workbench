import * as Papa from 'papaparse';
import ExcelJS from 'exceljs';
import { PrismaService } from '../../common/prisma.service';
import { assertPublicHttpUrl } from '../../common/ssrf-guard';

/** 数值化：去掉 $€£¥,% 千分位后 parseFloat；非数字返回 null。 */
export function toNum(v: any): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/[$€£¥%\s]/g, '').replace(/[,，]/g, '');
  if (s === '' || s === '-') return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
export function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }

export interface ParsedTable { rows: Record<string, any>[]; headers: string[]; label: string }
export interface DataSource { asset_id?: string; url?: string; csv_text?: string; sheet?: string }

async function download(url: string): Promise<Buffer> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    const ab = await res.arrayBuffer();
    if (ab.byteLength > 50 * 1024 * 1024) throw new Error('文件超过 50MB 上限。');
    return Buffer.from(ab);
  } finally {
    clearTimeout(t);
  }
}

function parseDelimited(text: string): ParsedTable {
  const r = Papa.parse<Record<string, any>>(text, { header: true, skipEmptyLines: 'greedy', dynamicTyping: false, transformHeader: (h) => h.trim() });
  const rows = (r.data || []).filter((x) => x && typeof x === 'object');
  const headers = (r.meta?.fields || (rows[0] ? Object.keys(rows[0]) : [])).filter(Boolean);
  return { rows, headers, label: '(text)' };
}
export function spreadsheetFormat(label: string, url: string, mime = ''): 'xlsx' | 'unsupported' | 'delimited' {
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch { /* The caller validates or downloads the URL. */ }
  const extension = (/(?:\.(xlsx|xlsm|xls|ods|csv|tsv))$/i.exec(label.split(/[?#]/, 1)[0]) ||
    /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i.exec(pathname))?.[1]?.toLowerCase();
  if (extension === 'csv' || extension === 'tsv') return 'delimited';
  if (extension === 'xls' || extension === 'xlsm' || extension === 'ods' || /opendocument\.spreadsheet|vnd\.ms-excel|macroenabled/i.test(mime)) return 'unsupported';
  if (extension === 'xlsx' || /officedocument\.spreadsheetml/i.test(mime)) return 'xlsx';
  return 'delimited';
}

export async function loadXlsxWorkbook(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  // ExcelJS declares its own ArrayBuffer-like Buffer, but accepts Node Buffer at runtime.
  await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
  return wb;
}

function cellValue(cell: ExcelJS.Cell): string | number | boolean | null {
  const value = cell.value;
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  // ExcelJS does not calculate formulas; only use the cached result in the file.
  if ('result' in value) {
    const result = value.result;
    return result instanceof Date ? result.toISOString() : typeof result === 'string' || typeof result === 'number' || typeof result === 'boolean' ? result : null;
  }
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('text' in value) return value.text;
  return cell.text || null;
}

export function worksheetToArrays(ws: ExcelJS.Worksheet): Array<Array<string | number | boolean | null>> {
  const rows: Array<Array<string | number | boolean | null>> = [];
  ws.eachRow((row) => {
    if (!row.hasValues) return;
    rows.push(Array.from({ length: row.cellCount }, (_, i) => cellValue(row.getCell(i + 1))));
  });
  return rows;
}

export async function parseXlsx(buf: Buffer, sheet?: string): Promise<ParsedTable> {
  const wb = await loadXlsxWorkbook(buf);
  const ws = (sheet && wb.getWorksheet(sheet)) || wb.worksheets[0];
  if (!ws) throw new Error('找不到工作表。');
  const values = worksheetToArrays(ws);
  const seen = new Set<string>();
  const width = values.reduce((max, row) => Math.max(max, row.length), 0);
  const headers = Array.from({ length: width }, (_, index) => {
    const base = String(values[0]?.[index] ?? '') || '__EMPTY';
    let name = base;
    for (let suffix = 1; seen.has(name); suffix++) name = `${base}_${suffix}`;
    seen.add(name);
    return name;
  });
  const rows = values.slice(1).map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? null])));
  return { rows, headers, label: ws.name };
}

/** 统一把 asset_id / url / csv_text 解析成表格（含 SSRF 守卫、租户校验、Excel/CSV 自适配）。 */
export async function resolveAndParse(src: DataSource, tenantId: string, prisma: PrismaService): Promise<ParsedTable> {
  if (typeof src.csv_text === 'string' && src.csv_text.trim()) {
    return { ...parseDelimited(src.csv_text), label: '(pasted text)' };
  }
  let url: string | undefined;
  let mime = '';
  let label = '';
  if (src.asset_id) {
    const asset = await prisma.asset.findUnique({ where: { id: String(src.asset_id) } });
    if (!asset || asset.tenantId !== tenantId) throw new Error('找不到该文件或无权访问(asset_id 不属于当前租户)。');
    url = asset.cdnUrl ?? asset.storageUrl ?? undefined;
    mime = String((asset as any).mimeType ?? '');
    label = (asset as any).fileName ?? (asset as any).filename ?? String(src.asset_id);
  } else if (src.url) {
    assertPublicHttpUrl(String(src.url), 'data_file url');
    url = String(src.url);
    label = url.split('/').pop() || url;
  } else {
    throw new Error('请提供 asset_id / url / csv_text 三者之一。');
  }
  if (!url) throw new Error('该文件没有可下载地址。');
  const format = spreadsheetFormat(label, url, mime);
  if (format === 'unsupported') throw new Error('暂不支持 .xls/.xlsm/.ods 表格，请转换为 .xlsx 或 CSV。');
  const buf = await download(url);
  const parsed = format === 'xlsx' ? await parseXlsx(buf, src.sheet) : parseDelimited(buf.toString('utf8'));
  return { ...parsed, label };
}

/** 在一组行里按列名正则找第一个匹配列。 */
export function colByRe(headers: string[], re: RegExp): string | undefined {
  return headers.find((h) => re.test(String(h ?? '').toLowerCase()));
}
export function sumCol(rows: Record<string, any>[], col?: string): number {
  if (!col) return 0;
  return round2(rows.reduce((a, r) => a + (toNum(r[col]) ?? 0), 0));
}
