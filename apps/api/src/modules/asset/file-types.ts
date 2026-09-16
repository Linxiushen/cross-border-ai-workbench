/**
 * 文件类型规范化 + 上传白名单 —— 单一事实源，被 asset.service(上传校验) 与
 * agent.service(附件抽取) 共用。
 *
 * 为什么要"按扩展名兜底"：浏览器给的 MIME 极不可靠 ——
 *   .csv 在装了 Excel 的 Windows 上常被报成 application/vnd.ms-excel；
 *   .md / .markdown 常常是空字符串；
 *   .xlsx/.docx 报 office 长 MIME；很多文件直接给 application/octet-stream。
 * 只按 MIME 校验会出现"前端选得了、后端 415 传不了"。故：扩展名优先决定规范 MIME。
 */

/** 扩展名 → 规范 MIME。扩展名是比浏览器 MIME 更可靠的信号。 */
export const EXT_TO_MIME: Record<string, string> = {
  // ── 图片 ──
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  tif: 'image/tiff', tiff: 'image/tiff',
  heic: 'image/heic', heif: 'image/heif',
  avif: 'image/avif',
  // ── 视频 ──
  mp4: 'video/mp4', m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  // ── 文档 ──
  pdf: 'application/pdf',
  rtf: 'application/rtf',
  // ── 表格（旧版 .xls / .xlsm / .ods 无法解析，不允许上传）──
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // ── Word / 演示 ──
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  odt: 'application/vnd.oasis.opendocument.text',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  odp: 'application/vnd.oasis.opendocument.presentation',
  // ── 纯文本 / 数据 ──
  txt: 'text/plain', text: 'text/plain', log: 'text/plain',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values', tab: 'text/tab-separated-values',
  md: 'text/markdown', markdown: 'text/markdown',
  json: 'application/json',
  ndjson: 'application/x-ndjson', jsonl: 'application/x-ndjson',
  xml: 'application/xml',
  yaml: 'application/x-yaml', yml: 'application/x-yaml',
  html: 'text/html', htm: 'text/html',
};

/** 允许的规范 MIME 集合（由 EXT_TO_MIME 值去重而来）。 */
const ALLOWED_MIME = new Set(Object.values(EXT_TO_MIME));

/** 浏览器 MIME 不可信的标记 —— 命中则以扩展名为准。 */
function isUselessMime(mime: string): boolean {
  return !mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream' || mime === 'application/unknown';
}

/** 取小写扩展名（不含点）。 */
export function extOf(filename: string): string {
  const m = /\.([a-z0-9]+)\s*$/i.exec((filename || '').trim());
  return m ? m[1].toLowerCase() : '';
}

/**
 * 规范化 MIME：扩展名优先（最可靠），其次用浏览器给的合法 MIME，最后 octet-stream。
 */
export function canonicalMime(filename: string, providedMime?: string): string {
  const ext = extOf(filename);
  if (ext === 'xls' || ext === 'xlsm' || ext === 'ods') return 'application/octet-stream';
  if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  const mime = (providedMime || '').toLowerCase().split(';')[0].trim();
  if (!isUselessMime(mime)) return mime;
  return 'application/octet-stream';
}

/** 该（规范）MIME 是否允许上传。图片/文本族放宽，其余按白名单精确匹配（挡可执行文件等）。 */
export function isAllowedMime(mime: string): boolean {
  const m = (mime || '').toLowerCase();
  if (ALLOWED_MIME.has(m)) return true;
  // 放宽常见安全族：任意 image/* 与 text/*（含未来新增子类型），但不放开 application/*。
  return /^image\//.test(m) || /^text\//.test(m);
}

/** 给用户看的、被拒时的友好类型清单。 */
export const SUPPORTED_HINT =
  '图片(jpg/png/webp/gif/svg/heic…)、视频(mp4/mov/webm)、表格(xlsx/csv/tsv)、PDF、Word(docx)、PPT、文本(txt/md/json/xml/yaml/html)';
