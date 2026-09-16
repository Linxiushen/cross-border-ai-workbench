import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StorageService } from '../../modules/storage/storage.service';

/**
 * chart_generate —— 把数据画成图(柱状/折线/饼图)。
 *
 * 对话框能分析数据(data_file_analyze/compare/利润/广告)却只能用文字说结果——补上"可视化"这一环。
 * 纯手写 SVG(零原生依赖)，上传对象存储后作为图片返回，聊天直接显示；用户也可点链接查看/下载。
 * provenance=real：图是对所给数据的确定性渲染，不增减数字。
 */

const PALETTE = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#0d9488'];
const W = 760, H = 440;

function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function num(v: any): number { const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[$€£¥%,\s]/g, '')); return Number.isFinite(n) ? n : 0; }
function niceLabel(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function barChart(title: string, pts: { label: string; value: number }[], xl: string, yl: string): string {
  const L = 64, R = 24, T = 48, B = 84;
  const pw = W - L - R, ph = H - T - B;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const step = pts.length ? pw / pts.length : pw;
  const bw = step * 0.62;
  const ticks = 4;
  let g = '';
  for (let i = 0; i <= ticks; i++) {
    const v = (max / ticks) * i;
    const y = T + ph - (v / max) * ph;
    g += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-width="1"/>`;
    g += `<text x="${L - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#6b7280">${niceLabel(v)}</text>`;
  }
  let bars = '';
  pts.forEach((p, i) => {
    const x = L + step * i + (step - bw) / 2;
    const bh = (p.value / max) * ph;
    const y = T + ph - bh;
    const c = PALETTE[i % PALETTE.length];
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, bh).toFixed(1)}" rx="3" fill="${c}"/>`;
    bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" font-size="11" fill="#374151">${niceLabel(p.value)}</text>`;
    const lbl = p.label.length > 10 ? p.label.slice(0, 9) + '…' : p.label;
    bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${(T + ph + 16).toFixed(1)}" text-anchor="end" font-size="11" fill="#374151" transform="rotate(-35 ${(x + bw / 2).toFixed(1)} ${(T + ph + 16).toFixed(1)})">${esc(lbl)}</text>`;
  });
  return `<line x1="${L}" y1="${T + ph}" x2="${W - R}" y2="${T + ph}" stroke="#9ca3af" stroke-width="1"/>${g}${bars}${yl ? `<text x="14" y="${T + ph / 2}" text-anchor="middle" font-size="11" fill="#6b7280" transform="rotate(-90 14 ${T + ph / 2})">${esc(yl)}</text>` : ''}`;
}

function lineChart(title: string, pts: { label: string; value: number }[], xl: string, yl: string): string {
  const L = 64, R = 24, T = 48, B = 84;
  const pw = W - L - R, ph = H - T - B;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const min = Math.min(0, ...pts.map((p) => p.value));
  const span = max - min || 1;
  const stepX = pts.length > 1 ? pw / (pts.length - 1) : 0;
  const xy = (i: number, v: number) => [L + stepX * i, T + ph - ((v - min) / span) * ph] as const;
  const ticks = 4;
  let g = '';
  for (let i = 0; i <= ticks; i++) {
    const v = min + (span / ticks) * i;
    const y = T + ph - ((v - min) / span) * ph;
    g += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="#e5e7eb"/>`;
    g += `<text x="${L - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#6b7280">${niceLabel(v)}</text>`;
  }
  const poly = pts.map((p, i) => xy(i, p.value).map((n) => n.toFixed(1)).join(',')).join(' ');
  let dots = '';
  pts.forEach((p, i) => {
    const [x, y] = xy(i, p.value);
    dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="#2563eb"/>`;
    const lbl = p.label.length > 10 ? p.label.slice(0, 9) + '…' : p.label;
    dots += `<text x="${x.toFixed(1)}" y="${(T + ph + 16).toFixed(1)}" text-anchor="end" font-size="11" fill="#374151" transform="rotate(-35 ${x.toFixed(1)} ${(T + ph + 16).toFixed(1)})">${esc(lbl)}</text>`;
  });
  return `<line x1="${L}" y1="${T + ph}" x2="${W - R}" y2="${T + ph}" stroke="#9ca3af"/>${g}<polyline points="${poly}" fill="none" stroke="#2563eb" stroke-width="2.5"/>${dots}${yl ? `<text x="14" y="${T + ph / 2}" text-anchor="middle" font-size="11" fill="#6b7280" transform="rotate(-90 14 ${T + ph / 2})">${esc(yl)}</text>` : ''}`;
}

function pieChart(title: string, pts: { label: string; value: number }[]): string {
  const cx = 230, cy = 50 + (H - 50 - 30) / 2, r = 140;
  const total = pts.reduce((a, p) => a + Math.max(0, p.value), 0) || 1;
  let ang = -Math.PI / 2;
  let slices = '';
  let legend = '';
  pts.forEach((p, i) => {
    const frac = Math.max(0, p.value) / total;
    const a2 = ang + frac * Math.PI * 2;
    const x1 = cx + r * Math.cos(ang), y1 = cy + r * Math.sin(ang);
    const x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
    const large = frac > 0.5 ? 1 : 0;
    const c = PALETTE[i % PALETTE.length];
    slices += `<path d="M${cx} ${cy} L${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${c}"/>`;
    const ly = 70 + i * 24;
    legend += `<rect x="470" y="${ly}" width="14" height="14" rx="2" fill="${c}"/><text x="492" y="${ly + 12}" font-size="12" fill="#374151">${esc(p.label.length > 16 ? p.label.slice(0, 15) + '…' : p.label)} (${(frac * 100).toFixed(1)}%)</text>`;
    ang = a2;
  });
  return slices + legend;
}

@Injectable()
export class ChartGenerateTool implements MCPTool {
  constructor(private readonly storage: StorageService) {}

  readonly definition: MCPToolDefinition = {
    name: 'chart_generate',
    description:
      '把数据画成图表(柱状 bar / 折线 line / 饼图 pie)，返回可显示/下载的图片链接。用于把分析结果可视化：TOP SKU 销量、各活动 ACOS、月度趋势、份额占比等。' +
      'data 传 [{label, value}] 数组(label=类别名，value=数值)。配合 data_file_analyze/compare/利润/广告 等分析结果使用。',
    avgDurationSec: 2,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['bar', 'line', 'pie'], description: '图表类型，默认 bar' },
        title: { type: 'string', description: '图表标题' },
        data: { type: 'array', description: '数据点 [{label, value}]', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'number' } }, required: ['label', 'value'] } },
        x_label: { type: 'string', description: 'X 轴说明(可选)' },
        y_label: { type: 'string', description: 'Y 轴说明(可选)' },
      },
      required: ['data'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const raw: any[] = Array.isArray(input?.data) ? input.data : [];
    const pts = raw.map((d) => ({ label: String(d?.label ?? ''), value: num(d?.value) })).filter((p) => p.label !== '').slice(0, 24);
    if (pts.length === 0) {
      return { output: { error: 'data 为空或格式不对，需要 [{label, value}]。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '无数据。' } };
    }
    const type = ['bar', 'line', 'pie'].includes(input?.type) ? input.type : 'bar';
    const title = String(input?.title ?? '').slice(0, 80);
    const inner = type === 'line' ? lineChart(title, pts, input?.x_label, input?.y_label) : type === 'pie' ? pieChart(title, pts) : barChart(title, pts, input?.x_label, input?.y_label);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">` +
      `<rect width="${W}" height="${H}" fill="#ffffff"/>` +
      (title ? `<text x="${W / 2}" y="28" text-anchor="middle" font-size="16" font-weight="600" fill="#111827">${esc(title)}</text>` : '') +
      inner +
      `</svg>`;

    const key = `charts/${ctx.tenantId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.svg`;
    try {
      const up = await this.storage.putObject({ key, body: Buffer.from(svg, 'utf8'), contentType: 'image/svg+xml', cacheControl: 'public, max-age=604800' });
      return {
        output: { chart_url: up.publicUrl, type, title, points: pts.length, note: `已生成${type === 'pie' ? '饼图' : type === 'line' ? '折线图' : '柱状图'}：${up.publicUrl}` },
        artifacts: [{ kind: 'image' as any, url: up.publicUrl, name: `${title || 'chart'}.svg` } as any],
        creditsCharged: 2,
        provenance: { source: 'real', confidence: 1, freshness: new Date().toISOString(), note: '对所给数据的确定性 SVG 渲染，数值未增减。' },
      };
    } catch (e: any) {
      return { output: { error: `生成/上传失败：${e?.message ?? e}` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '上传失败。' } };
    }
  }
}

export const CHART_TOOLS = [ChartGenerateTool];
