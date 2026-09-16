import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';

/**
 * ab_test_analyze —— A/B 测试结果统计分析(双比例 z 检验)。
 * 配合已有的 ab_test_planner(规划样本量)，这个负责"跑完之后给不给上"——算转化率、提升、显著性(p值/置信度)、
 * 赢家，以及不显著时还需多少样本。纯统计计算(provenance=real)，不编造。
 */
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const normCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const round = (n: number, d = 4) => { const f = 10 ** d; return Math.round((n + Number.EPSILON) * f) / f; };
function num(v: any): number { const n = typeof v === 'number' ? v : parseFloat(String(v)); return Number.isFinite(n) ? n : NaN; }

@Injectable()
export class AbTestAnalyzeTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'ab_test_analyze',
    description:
      'A/B 测试结果分析(双比例 z 检验)。给两组的 访客数 + 转化数(下单/点击)，算各自转化率、相对提升、统计显著性(p值/置信度)、赢家判定；' +
      '不显著时给"还需多少样本"。用于主图/价格/listing/广告 A/B 测完拍板。' +
      '输入 a:{visitors,conversions} b:{visitors,conversions}；可选 confidence_level(默认0.95)。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        a: { type: 'object', description: '对照组 A {visitors, conversions}', properties: { visitors: { type: 'number' }, conversions: { type: 'number' } } },
        b: { type: 'object', description: '实验组 B {visitors, conversions}', properties: { visitors: { type: 'number' }, conversions: { type: 'number' } } },
        confidence_level: { type: 'number', description: '显著性水平，默认 0.95' },
      },
      required: ['a', 'b'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
    const nA = num(input?.a?.visitors), cA = num(input?.a?.conversions);
    const nB = num(input?.b?.visitors), cB = num(input?.b?.conversions);
    if (![nA, cA, nB, cB].every(Number.isFinite) || nA <= 0 || nB <= 0) {
      return { output: { error: '需要 a/b 各自的 visitors(>0) 与 conversions。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '入参不足。' } };
    }
    if (cA > nA || cB > nB) {
      return { output: { error: 'conversions 不能大于 visitors。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '数据矛盾。' } };
    }
    const conf = Number.isFinite(num(input?.confidence_level)) ? num(input.confidence_level) : 0.95;
    const pA = cA / nA, pB = cB / nB;
    const pooled = (cA + cB) / (nA + nB);
    const se = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
    const z = se > 0 ? (pB - pA) / se : 0;
    const pValue = round(2 * (1 - normCdf(Math.abs(z))), 5);
    const significant = pValue < 1 - conf;
    const liftPct = pA > 0 ? round(((pB - pA) / pA) * 100, 2) : null;
    const winner = !significant ? '尚无显著赢家' : pB > pA ? 'B' : 'A';

    // 不显著时：达到当前观测效应、80% 检验力、给定显著性 所需的每组样本量
    let requiredPerVariant: number | null = null;
    if (!significant) {
      const zAlpha = 1.959963985; // 95%
      const zBeta = 0.841621234; // 80% power
      const diff = Math.abs(pB - pA);
      if (diff > 0) requiredPerVariant = Math.ceil(((zAlpha + zBeta) ** 2 * (pA * (1 - pA) + pB * (1 - pB))) / (diff * diff));
    }

    return {
      output: {
        variantA: { visitors: nA, conversions: cA, cvrPct: round(pA * 100, 2) },
        variantB: { visitors: nB, conversions: cB, cvrPct: round(pB * 100, 2) },
        relativeLiftPct: liftPct,
        zScore: round(z, 3),
        pValue,
        confidenceLevel: conf,
        significant,
        confidencePct: round((1 - pValue) * 100, 2),
        winner,
        requiredSamplePerVariant: requiredPerVariant,
        recommendation: significant
          ? `B 相对 A ${liftPct != null && liftPct >= 0 ? '提升' : '下降'} ${Math.abs(liftPct ?? 0)}%，在 ${Math.round(conf * 100)}% 置信度下显著(p=${pValue}) → 采用 ${winner}。`
          : `差异不显著(p=${pValue} ≥ ${round(1 - conf, 3)})，还不能下结论。${requiredPerVariant ? `要坐实当前效应，每组约还需累计到 ${requiredPerVariant} 访客。` : '增大样本或检查实验设计。'}`,
      },
      creditsCharged: 2,
      provenance: { source: 'real', confidence: 1, note: '双比例 z 检验的确定性统计计算，正态近似 p 值；样本量为标准功效公式估算。' },
    };
  }
}

export const EXPERIMENT_TOOLS = [AbTestAnalyzeTool];
