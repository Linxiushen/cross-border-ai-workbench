import { Injectable, Logger } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StorageService } from '../../modules/storage/storage.service';

/**
 * report_generate —— 把分析结论 + 图表打包成一份带封面/排版的经营报告。
 * 默认产出自包含 HTML(中文原生、含图表/表格/KPI，可一键打印成 PDF)；format='pdf' 时best-effort
 * 用项目已有的 Playwright/CDP 浏览器渲染真·PDF，失败回退 HTML。上传对象存储后返回链接。
 * 闭环：data_file_analyze/compare → chart_generate → report_generate。
 */
function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildHtml(title: string, subtitle: string, sections: any[], dateStr: string): string {
  const css = `
  *{box-sizing:border-box} body{margin:0;font-family:-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",Helvetica,Arial,sans-serif;color:#1f2937;line-height:1.6}
  .wrap{max-width:880px;margin:0 auto;padding:48px 40px}
  .cover{border-bottom:4px solid #2563eb;padding-bottom:24px;margin-bottom:32px}
  .cover h1{font-size:30px;margin:0 0 8px;color:#111827}
  .cover .sub{font-size:15px;color:#6b7280}
  .cover .date{font-size:13px;color:#9ca3af;margin-top:10px}
  h2{font-size:19px;color:#1e40af;border-left:4px solid #2563eb;padding-left:10px;margin:34px 0 12px}
  p{margin:8px 0} ul{margin:8px 0 8px 4px;padding-left:20px} li{margin:4px 0}
  table{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px}
  th,td{border:1px solid #e5e7eb;padding:8px 10px;text-align:left} th{background:#f3f4f6;font-weight:600;color:#374151}
  tr:nth-child(even) td{background:#fafafa}
  .kpis{display:flex;flex-wrap:wrap;gap:12px;margin:12px 0}
  .kpi{flex:1;min-width:140px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px}
  .kpi .v{font-size:22px;font-weight:700;color:#2563eb} .kpi .k{font-size:12px;color:#6b7280;margin-top:2px}
  img.chart{max-width:100%;border:1px solid #eee;border-radius:8px;margin:12px 0}
  .foot{margin-top:40px;border-top:1px solid #e5e7eb;padding-top:12px;font-size:12px;color:#9ca3af}
  @media print{.wrap{padding:0}}`;
  const body = (sections || []).map((s: any) => {
    let h = `<h2>${esc(s?.heading ?? '')}</h2>`;
    if (Array.isArray(s?.kpis) && s.kpis.length) {
      h += `<div class="kpis">${s.kpis.map((k: any) => `<div class="kpi"><div class="v">${esc(k?.value)}</div><div class="k">${esc(k?.label)}</div></div>`).join('')}</div>`;
    }
    if (s?.text) h += String(s.text).split(/\n\n+/).map((p: string) => `<p>${esc(p)}</p>`).join('');
    if (Array.isArray(s?.bullets) && s.bullets.length) h += `<ul>${s.bullets.map((b: any) => `<li>${esc(b)}</li>`).join('')}</ul>`;
    if (s?.table?.columns && Array.isArray(s.table.rows)) {
      const cols = s.table.columns;
      h += `<table><thead><tr>${cols.map((c: any) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${s.table.rows
        .map((r: any) => `<tr>${(Array.isArray(r) ? r : cols.map((c: any) => r?.[c])).map((c: any) => `<td>${esc(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table>`;
    }
    if (s?.chart_url) h += `<img class="chart" src="${esc(s.chart_url)}" alt="chart"/>`;
    return h;
  }).join('');
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${css}</style></head><body><div class="wrap"><div class="cover"><h1>${esc(title)}</h1>${subtitle ? `<div class="sub">${esc(subtitle)}</div>` : ''}<div class="date">生成于 ${esc(dateStr)} · Neptune.AI 经营大脑</div></div>${body}<div class="foot">本报告由 Neptune.AI 自动生成；数字来自所提供的真实数据/分析结果。</div></div></body></html>`;
}

async function tryPdf(html: string, logger: Logger): Promise<Buffer | null> {
  const cdp = process.env.BROWSER_CDP_URL?.trim();
  if (!cdp) return null;
  let browser: any;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.connectOverCDP(cdp, { timeout: 15000 });
    const ctx = browser.contexts()[0] ?? (await browser.newContext());
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'networkidle', timeout: 20000 });
    const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' } });
    await page.close();
    return Buffer.from(pdf);
  } catch (e: any) {
    logger.warn(`report pdf render failed, fallback to html: ${e?.message ?? e}`);
    return null;
  } finally {
    try { await browser?.close(); } catch { /* connectOverCDP close = disconnect only */ }
  }
}

@Injectable()
export class ReportGenerateTool implements MCPTool {
  private readonly logger = new Logger(ReportGenerateTool.name);
  constructor(private readonly storage: StorageService) {}

  readonly definition: MCPToolDefinition = {
    name: 'report_generate',
    description:
      '把分析结论+图表打包成一份带封面/排版的经营报告，返回可分享/下载链接。sections 传 [{heading, text?, bullets?, kpis?:[{label,value}], table?:{columns,rows}, chart_url?}]；' +
      'chart_url 可填 chart_generate 生成的图。format: html(默认，可一键打印PDF) 或 pdf(用浏览器渲染真PDF，失败回退HTML)。' +
      '用于"给我出一份经营/广告/选品报告"。',
    avgDurationSec: 6, preferredTier: 'sonnet', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '报告标题' },
        subtitle: { type: 'string', description: '副标题(可选，如时间范围/店铺)' },
        sections: {
          type: 'array',
          description: '章节列表',
          items: {
            type: 'object',
            properties: {
              heading: { type: 'string', description: '小节标题' },
              text: { type: 'string', description: '正文(可空)' },
              bullets: { type: 'array', items: { type: 'string' }, description: '要点列表(可空)' },
              chart_url: { type: 'string', description: 'chart_generate 生成的图 URL(可空)' },
              kpis: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } } }, description: 'KPI 卡片(可空)' },
              table: { type: 'object', properties: { columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: {} } }, description: '表格(可空)' },
            },
          },
        },
        format: { type: 'string', enum: ['html', 'pdf'], description: '默认 html' },
      },
      required: ['title', 'sections'],
    },
    estimateCredits: () => 6,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const title = String(input?.title ?? '经营报告').slice(0, 120);
    const sections = Array.isArray(input?.sections) ? input.sections : [];
    if (!sections.length) return { output: { error: 'sections 为空，没有内容可生成。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '无内容。' } };
    const dateStr = new Date().toISOString().slice(0, 10);
    const html = buildHtml(title, String(input?.subtitle ?? ''), sections, dateStr);

    let body: Buffer = Buffer.from(html, 'utf8');
    let ext = 'html', contentType = 'text/html; charset=utf-8', renderedPdf = false;
    if (input?.format === 'pdf') {
      const pdf = await tryPdf(html, this.logger);
      if (pdf) { body = pdf; ext = 'pdf'; contentType = 'application/pdf'; renderedPdf = true; }
    }
    const key = `reports/${ctx.tenantId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    try {
      const up = await this.storage.putObject({ key, body, contentType, cacheControl: 'private, max-age=86400' });
      return {
        output: {
          report_url: up.publicUrl,
          format: ext,
          requestedPdf: input?.format === 'pdf',
          pdfRendered: renderedPdf,
          sections: sections.length,
          note:
            `已生成报告「${title}」：${up.publicUrl}` +
            (input?.format === 'pdf' && !renderedPdf ? '（PDF 渲染不可用，已回退 HTML；浏览器打开后 Ctrl+P 可另存为 PDF）' : ext === 'html' ? '（HTML 版，浏览器打开 Ctrl+P 可存 PDF）' : ''),
        },
        artifacts: [{ kind: 'file' as any, url: up.publicUrl, name: `${title}.${ext}` } as any],
        creditsCharged: 6,
        provenance: { source: 'real', confidence: 1, freshness: new Date().toISOString(), note: '把所给内容确定性排版成报告文件，未增改数据。' },
      };
    } catch (e: any) {
      return { output: { error: `上传失败：${e?.message ?? e}` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '上传失败。' } };
    }
  }
}

export const REPORT_TOOLS = [ReportGenerateTool];
