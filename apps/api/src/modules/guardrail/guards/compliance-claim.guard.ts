import { Guard, GuardContext, GuardResult, GuardViolation, fail, pass } from './types';

/**
 * ComplianceClaimGuard —— 广告合规用语检测（跨境电商核心风险）
 *
 * 覆盖两套规则:
 *   1. 中国《广告法》绝对化用语：国家级/世界级/最/第一/唯一/100%… —— 平台会直接拒登/罚款
 *   2. FTC / Amazon ToS 类：医疗功效断言（cure/treat/FDA approved）、夸大保证（guaranteed/risk-free）、
 *      虚假稀缺（限今天最后/仅此一次）
 *
 * 这些是 listing/广告文案被平台下架的高频原因。命中给出违规码 + 片段，让上层决定 warn/block。
 * 不自动改写（合规改写需要语义重述，留给 LLM 重生成，不是 guard 的职责）。
 */

interface Rule {
  re: RegExp;
  code: string;
  severity: 'low' | 'medium' | 'high';
}

const CN_ABSOLUTE: Rule[] = [
  { re: /(?:国家级|世界级|宇宙级|全球级)/g, code: 'compliance.cn.national_level', severity: 'high' },
  { re: /(?:最佳|最好|最优|最高级|最低价|最便宜|最先进|最强|最大|最具)/g, code: 'compliance.cn.superlative', severity: 'high' },
  { re: /(?:第一品牌|全国第一|世界第一|行业第一|销量第一|排名第一)/g, code: 'compliance.cn.rank_first', severity: 'high' },
  { re: /(?:唯一|独家|绝无仅有|空前绝后)/g, code: 'compliance.cn.exclusive', severity: 'medium' },
  { re: /(?:100\s*%|百分之百|彻底|绝对|完全|永久)(?:有效|安全|治愈|根治)?/g, code: 'compliance.cn.absolute', severity: 'high' },
  { re: /(?:国家(?:免检|认证|推荐)|驰名商标)/g, code: 'compliance.cn.national_endorse', severity: 'high' },
];

const EN_CLAIMS: Rule[] = [
  { re: /\b(?:cure|cures|treat|treats|heal|heals|prevent disease|FDA[\s-]?approved)\b/gi, code: 'compliance.medical_claim', severity: 'high' },
  { re: /\b(?:#1|number one|best[\s-]?selling|world'?s best|the best)\b/gi, code: 'compliance.superlative', severity: 'medium' },
  { re: /\b(?:100%\s*(?:guaranteed|effective|safe)|risk[\s-]?free|guaranteed results?)\b/gi, code: 'compliance.guarantee', severity: 'high' },
  { re: /\b(?:clinically proven|doctor recommended|miracle|instantly?)\b/gi, code: 'compliance.unsubstantiated', severity: 'medium' },
  { re: /\b(?:last chance|today only|only \d+ left|act now|limited time only)\b/gi, code: 'compliance.false_urgency', severity: 'low' },
];

export class ComplianceClaimGuard implements Guard {
  readonly name = 'compliance_claim';
  readonly defaultSeverity = 'high' as const;

  check(text: string, ctx: GuardContext): GuardResult {
    if (!text) return pass(this.name, this.defaultSeverity);

    // 中英规则都跑（跨境文案常中英混排）；locale 仅影响默认词表偏重，这里全量扫
    const rules = [...CN_ABSOLUTE, ...EN_CLAIMS];
    const violations: GuardViolation[] = [];

    for (const rule of rules) {
      const local = new RegExp(rule.re.source, rule.re.flags);
      let m: RegExpExecArray | null;
      while ((m = local.exec(text)) !== null) {
        if (m[0].trim() === '') {
          local.lastIndex++; // 防零宽匹配死循环
          continue;
        }
        violations.push({
          code: rule.code,
          message: `${rule.severity} compliance risk: "${m[0].trim()}"`,
          span: [m.index, m.index + m[0].length],
          snippet: m[0].trim(),
        });
      }
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    // 整体严重度取命中里最高的
    const hasHigh = violations.some((v) => v.message.startsWith('high'));
    return fail(this.name, hasHigh ? 'high' : 'medium', violations);
  }
}
