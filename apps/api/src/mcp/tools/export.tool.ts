import { Injectable } from '@nestjs/common';
import * as Papa from 'papaparse';
import ExcelJS from 'exceljs';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StorageService } from '../../modules/storage/storage.service';

/**
 * export_data —— 把 Agent 整理好的表格数据导出成可下载文件(Excel/CSV)，返回下载链接。
 *
 * 配合 data_file_analyze 形成"数据进 → 分析 → 成果出"闭环：埋词表、选品对比、补货计划、关键词矩阵…
 * Agent 把 rows(对象数组或二维数组) + columns 传进来，本工具生成 xlsx/csv 上传到对象存储，给公网下载 URL。
 */
function safeName(s: string): string {
  return (s || 'export').replace(/[^\w一-龥.\-]+/g, '_').slice(0, 60);
}

@Injectable()
export class ExportDataTool implements MCPTool {
  constructor(private readonly storage: StorageService) {}

  readonly definition: MCPToolDefinition = {
    name: 'export_data',
    description:
      '把整理好的表格数据导出成可下载的 Excel(.xlsx) 或 CSV 文件，返回下载链接。用于产出可交付成果：埋词表/选品对比表/补货计划/关键词优先级矩阵/竞品对比等。' +
      'rows 传对象数组(如 [{SKU:"A",月销:100}]) 或二维数组；columns 指定列顺序(可选)。format 默认 xlsx。',
    avgDurationSec: 2,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        rows: { type: 'array', description: '数据行：对象数组(键=列名) 或 二维数组(每行一个数组)', items: {} },
        columns: { type: 'array', items: { type: 'string' }, description: '列顺序/表头(可选；对象数组时缺省取第一行的键)' },
        format: { type: 'string', enum: ['xlsx', 'csv'], description: '导出格式，默认 xlsx' },
        filename: { type: 'string', description: '文件名(不含扩展名，可选)' },
        sheet_name: { type: 'string', description: 'Excel 工作表名(可选)' },
        title: { type: 'string', description: '可选标题(写在第一行)' },
      },
      required: ['rows'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const rows: any[] = Array.isArray(input?.rows) ? input.rows : [];
    if (!rows.length) {
      return { output: { error: 'rows 为空，没有可导出的数据。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '无数据。' } };
    }
    const format = input?.format === 'csv' ? 'csv' : 'xlsx';
    const isAoA = Array.isArray(rows[0]);
    let columns: string[] = Array.isArray(input?.columns) && input.columns.length ? input.columns.map(String) : isAoA ? [] : Object.keys(rows[0] ?? {});

    // 规整成二维数组(含表头)用于写文件
    let aoa: any[][];
    if (isAoA) {
      aoa = columns.length ? [columns, ...rows] : rows;
    } else {
      aoa = [columns, ...rows.map((r) => columns.map((c) => r?.[c] ?? ''))];
    }
    if (input?.title) aoa = [[String(input.title)], ...aoa];

    let body: Buffer;
    let contentType: string;
    let ext: string;
    try {
      if (format === 'csv') {
        const csv = Papa.unparse(aoa);
        body = Buffer.from('﻿' + csv, 'utf8'); // BOM 让 Excel 正确识别 UTF-8
        contentType = 'text/csv; charset=utf-8';
        ext = 'csv';
      } else {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet(safeName(input?.sheet_name || 'Sheet1').slice(0, 31));
        for (const row of aoa) {
          ws.addRow(row.map((value) => value == null ? null :
            typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date
              ? value : JSON.stringify(value)));
        }
        body = Buffer.from(await wb.xlsx.writeBuffer());
        contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        ext = 'xlsx';
      }
    } catch (e: any) {
      return { output: { error: `生成文件失败：${e?.message ?? e}` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '导出失败。' } };
    }

    const fname = `${safeName(input?.filename || 'export')}.${ext}`;
    const key = `exports/${ctx.tenantId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${fname}`;
    try {
      const up = await this.storage.putObject({ key, body, contentType, cacheControl: 'private, max-age=86400' });
      return {
        output: {
          download_url: up.publicUrl,
          filename: fname,
          format,
          rowCount: isAoA ? rows.length : rows.length,
          columns: columns.length ? columns : undefined,
          sizeBytes: up.size,
          note: `已导出 ${rows.length} 行为 ${ext.toUpperCase()}，点击下载：${up.publicUrl}`,
        },
        artifacts: [{ kind: 'file' as any, url: up.publicUrl, name: fname } as any],
        creditsCharged: 2,
        provenance: { source: 'real', confidence: 1, freshness: new Date().toISOString(), note: '把 Agent 提供的数据确定性写成文件并上传，内容即输入数据。' },
      };
    } catch (e: any) {
      return { output: { error: `上传失败：${e?.message ?? e}` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '存储上传失败。' } };
    }
  }
}

export const EXPORT_TOOLS = [ExportDataTool];
