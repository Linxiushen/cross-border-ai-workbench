import { describe, it, expect } from 'vitest';
import { canonicalMime, isAllowedMime, extOf } from './file-types';

describe('file-types canonicalMime', () => {
  it('扩展名优先于不可靠的浏览器 MIME（.csv 被报成 vnd.ms-excel）', () => {
    expect(canonicalMime('orders.csv', 'application/vnd.ms-excel')).toBe('text/csv');
  });
  it('.md 空 MIME → text/markdown（按扩展名）', () => {
    expect(canonicalMime('readme.md', '')).toBe('text/markdown');
  });
  it('.xlsx octet-stream → 规范 office MIME', () => {
    expect(canonicalMime('data.xlsx', 'application/octet-stream')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });
  it('无扩展名但有合法 MIME → 用该 MIME', () => {
    expect(canonicalMime('blob', 'image/png')).toBe('image/png');
  });
  it('无扩展名且 MIME 不可用 → octet-stream（将被拒）', () => {
    expect(canonicalMime('blob', '')).toBe('application/octet-stream');
  });
  it('大小写/带 charset 的 MIME 也能归一', () => {
    expect(canonicalMime('note', 'TEXT/Plain; charset=utf-8')).toBe('text/plain');
  });
});

describe('file-types isAllowedMime', () => {
  it('允许常见类型：csv/xlsx/docx/pdf/png/mp4', () => {
    for (const f of ['a.csv', 'a.xlsx', 'a.docx', 'a.pdf', 'a.png', 'a.mp4']) {
      expect(isAllowedMime(canonicalMime(f, ''))).toBe(true);
    }
  });
  it('拒绝旧版表格，但保留被浏览器误报为 Excel 的 CSV', () => {
    for (const file of ['legacy.xls', 'macro.xlsm', 'open.ods']) {
      expect(isAllowedMime(canonicalMime(file, 'application/octet-stream'))).toBe(false);
      expect(isAllowedMime(canonicalMime(file, 'text/plain'))).toBe(false);
    }
    expect(isAllowedMime(canonicalMime('legacy.xls', 'application/vnd.ms-excel'))).toBe(false);
    expect(isAllowedMime(canonicalMime('orders.csv', 'application/vnd.ms-excel'))).toBe(true);
  });
  it('放宽 image/* 与 text/* 族', () => {
    expect(isAllowedMime('image/jpeg')).toBe(true);
    expect(isAllowedMime('text/whatever')).toBe(true);
  });
  it('拒绝可执行/未知二进制', () => {
    expect(isAllowedMime('application/x-msdownload')).toBe(false);
    expect(isAllowedMime('application/octet-stream')).toBe(false);
    expect(isAllowedMime('application/x-sh')).toBe(false);
  });
});

describe('extOf', () => {
  it('取小写扩展名', () => {
    expect(extOf('REPORT.PDF')).toBe('pdf');
    expect(extOf('/tenant/upload/2026/x.Xlsx')).toBe('xlsx');
    expect(extOf('noext')).toBe('');
  });
});
