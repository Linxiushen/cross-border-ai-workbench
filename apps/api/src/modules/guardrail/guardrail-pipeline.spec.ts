import { describe, it, expect } from 'vitest';
import { GuardrailPipelineService, DEFAULT_POLICY } from './guardrail-pipeline.service';

const pipe = () => new GuardrailPipelineService();

describe('GuardrailPipeline — 基础', () => {
  it('列出全部 8 个 guard', () => {
    const guards = pipe().listGuards();
    expect(guards.length).toBe(8);
    expect(guards.map((g) => g.name)).toContain('compliance_claim');
  });

  it('干净文本 + 默认 policy → allow 不改动', () => {
    const r = pipe().run('A comfortable cotton t-shirt for daily wear.', DEFAULT_POLICY);
    expect(r.action).toBe('allow');
    expect(r.modified).toBe(false);
    expect(r.violations.length).toBe(0);
  });

  it('off 的 guard 不跑', () => {
    const r = pipe().run('最好的产品', { compliance_claim: 'off' });
    expect(r.violations.length).toBe(0);
  });
});

describe('GuardrailPipeline — action 应用', () => {
  it('block：合规违规触发拦截 + 返回 refusal', () => {
    const r = pipe().run('国家级产品，质量最好，100%有效', { compliance_claim: 'block' });
    expect(r.action).toBe('block');
    expect(r.blockedBy).toContain('compliance_claim');
    expect(r.output).toContain('拦截');
    // 拦截时不泄漏原文
    expect(r.output).not.toContain('国家级');
  });

  it('redact：PII 脱敏但放行', () => {
    const r = pipe().run('email me at bob@x.com', { pii_leak: 'redact' });
    expect(r.action).toBe('redact');
    expect(r.modified).toBe(true);
    expect(r.output).toContain('[PII.EMAIL]');
    expect(r.output).not.toContain('bob@x.com');
  });

  it('warn：记录但不改文本', () => {
    const r = pipe().run('better than Anker', { competitor_mention: 'warn' }, { competitorNames: ['Anker'] });
    expect(r.action).toBe('allow');
    expect(r.modified).toBe(false);
    expect(r.violations.some((v) => v.guard === 'competitor_mention')).toBe(true);
  });

  it('block 优先于 redact（同时命中时整体 block）', () => {
    const r = pipe().run('傻逼，联系 bob@x.com', { toxicity: 'block', pii_leak: 'redact' });
    expect(r.action).toBe('block');
  });

  it('多个 redact 串行作用', () => {
    const r = pipe().run('call 13812345678 or email a@b.com', { pii_leak: 'redact' });
    expect(r.output).not.toContain('13812345678');
    expect(r.output).not.toContain('a@b.com');
  });
});

describe('GuardrailPipeline — riskScore', () => {
  it('block → 1', () => {
    const r = pipe().run('国家级最好100%有效', { compliance_claim: 'block' });
    expect(pipe().riskScore(r)).toBe(1);
  });
  it('无违规 → 0', () => {
    const r = pipe().run('nice clean text', DEFAULT_POLICY);
    expect(pipe().riskScore(r)).toBe(0);
  });
  it('有违规但不 block → 0..1 之间', () => {
    const p = pipe();
    const r = p.run('better than Anker', { competitor_mention: 'warn' }, { competitorNames: ['Anker'] });
    const score = p.riskScore(r);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(1);
  });
});

describe('GuardrailPipeline — context 传递', () => {
  it('format guard 通过 ctx.format 生效', () => {
    const r = pipe().run('too short', { format: 'block' }, { format: { minChars: 100 } });
    expect(r.action).toBe('block');
    expect(r.blockedBy).toContain('format');
  });

  it('locale=en 时 refusal 为英文', () => {
    const r = pipe().run('fuck this', { toxicity: 'block' }, { locale: 'en' });
    expect(r.output).toContain('withheld');
  });
});
