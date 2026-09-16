import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import { loadXlsxWorkbook, parseXlsx, spreadsheetFormat } from './data-file.util';
import { ExportDataTool } from './export.tool';

describe('Excel data files', () => {
  it('reads a selected sheet with duplicate headers and cached formula values', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Other').addRow(['Unused']);
    const sheet = workbook.addWorksheet('Sales');
    sheet.addRow(['SKU', 'Sales', 'Sales']);
    sheet.addRow(['A-1', 12, { formula: '2*3', result: 6 }, 'Extra']);
    sheet.addRow(['A-2', null, 4]);

    const parsed = await parseXlsx(Buffer.from(await workbook.xlsx.writeBuffer()), 'Sales');

    expect(parsed.label).toBe('Sales');
    expect(parsed.headers).toEqual(['SKU', 'Sales', 'Sales_1', '__EMPTY']);
    expect(parsed.rows).toEqual([
      { SKU: 'A-1', Sales: 12, Sales_1: 6, __EMPTY: 'Extra' },
      { SKU: 'A-2', Sales: null, Sales_1: 4, __EMPTY: null },
    ]);
  });

  it('rejects legacy spreadsheet formats while retaining CSV and XLSX', () => {
    expect(spreadsheetFormat('report.xls', 'https://example.com/report.xls')).toBe('unsupported');
    expect(spreadsheetFormat('report.ods', 'https://example.com/report.ods')).toBe('unsupported');
    expect(spreadsheetFormat('report.xlsm', 'https://example.com/report.xlsm')).toBe('unsupported');
    expect(spreadsheetFormat('report.xlsx', 'https://example.com/report.xlsx')).toBe('xlsx');
    expect(spreadsheetFormat('report.xlsx', 'https://example.com/report.xlsx?next=backup.csv')).toBe('xlsx');
    expect(spreadsheetFormat('report.csv', 'https://example.com/report.csv', 'application/vnd.ms-excel')).toBe('delimited');
  });

  it('exports a readable XLSX workbook and preserves CSV output', async () => {
    let uploaded: { body: Buffer; contentType: string } | undefined;
    const storage = {
      putObject: vi.fn(async (file: { body: Buffer; contentType: string }) => {
        uploaded = file;
        return { publicUrl: 'https://example.com/export', size: file.body.length };
      }),
    };
    const tool = new ExportDataTool(storage as any);
    const input = { rows: [{ SKU: 'A-1', Units: 2 }, { SKU: 'A-2', Units: 3 }], sheet_name: 'Sales' };
    const result = await tool.execute(input, { tenantId: 'tenant-1' } as any);

    expect(result.output).toMatchObject({ format: 'xlsx', rowCount: 2 });
    expect(uploaded?.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const workbook = await loadXlsxWorkbook(uploaded!.body);
    expect(workbook.getWorksheet('Sales')?.getRow(1).values).toEqual([, 'SKU', 'Units']);
    expect(workbook.getWorksheet('Sales')?.getRow(2).values).toEqual([, 'A-1', 2]);

    await tool.execute({ ...input, format: 'csv' }, { tenantId: 'tenant-1' } as any);
    expect(uploaded?.contentType).toBe('text/csv; charset=utf-8');
    expect(uploaded?.body.toString('utf8')).toBe('\uFEFFSKU,Units\r\nA-1,2\r\nA-2,3');
  });
});
