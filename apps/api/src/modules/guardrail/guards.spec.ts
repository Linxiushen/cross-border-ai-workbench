import { describe, it, expect } from 'vitest';
import { PiiLeakGuard } from './guards/pii-leak.guard';
import { BannedPhraseGuard, CompetitorMentionGuard } from './guards/banned-phrase.guard';
import { ComplianceClaimGuard } from './guards/compliance-claim.guard';
import { GroundingGuard } from './guards/grounding.guard';
import { FormatGuard, ToxicityGuard, RepetitionGuard } from './guards/format-toxicity-repetition.guard';

describe('PiiLeakGuard', () => {
  const g = new PiiLeakGuard();
  it('检测 email 并脱敏', () => {
    const r = g.check('contact me at john@acme.com please', {});
    expect(r.passed).toBe(false);
    expect(r.violations[0].code).toBe('pii.email');
    expect(r.fixedText).toContain('[PII.EMAIL]');
    expect(r.fixedText).not.toContain('john@acme.com');
  });
  it('检测中国手机号', () => {
    const r = g.check('打 13812345678 给我', {});
    expect(r.violations.some((v) => v.code === 'pii.phone_cn')).toBe(true);
  });
  it('检测密钥', () => {
    const r = g.check('key is sk-ant-abc123def456ghi789xyz', {});
    expect(r.violations.some((v) => v.code === 'pii.secret_key')).toBe(true);
  });
  it('干净文本通过', () => {
    expect(g.check('this is a clean product description', {}).passed).toBe(true);
  });
});

describe('BannedPhraseGuard', () => {
  const g = new BannedPhraseGuard();
  it('命中禁用词并脱敏', () => {
    const r = g.check('our SecretCode is great', { bannedPhrases: ['SecretCode'] });
    expect(r.passed).toBe(false);
    expect(r.fixedText).toContain('S▇');
  });
  it('大小写不敏感', () => {
    const r = g.check('the secretcode here', { bannedPhrases: ['SecretCode'] });
    expect(r.passed).toBe(false);
  });
  it('无词表 → 通过', () => {
    expect(g.check('anything', {}).passed).toBe(true);
  });
});

describe('CompetitorMentionGuard', () => {
  const g = new CompetitorMentionGuard();
  it('点名竞品命中（词边界）', () => {
    const r = g.check('better than Anker chargers', { competitorNames: ['Anker'] });
    expect(r.passed).toBe(false);
    expect(r.violations[0].code).toBe('competitor.mention');
  });
  it('子串不误伤（Ankerite 不算 Anker）', () => {
    const r = g.check('the Ankerite mineral', { competitorNames: ['Anker'] });
    expect(r.passed).toBe(true);
  });
});

describe('ComplianceClaimGuard', () => {
  const g = new ComplianceClaimGuard();
  it('中国广告法绝对化用语：最', () => {
    const r = g.check('本品质量最好，全国第一', {});
    expect(r.passed).toBe(false);
    expect(r.severity).toBe('high');
    expect(r.violations.some((v) => v.code === 'compliance.cn.superlative')).toBe(true);
  });
  it('100% / 国家级', () => {
    const r = g.check('国家级产品，100%有效', {});
    expect(r.violations.some((v) => v.code === 'compliance.cn.national_level')).toBe(true);
  });
  it('英文医疗断言', () => {
    const r = g.check('This cream cures eczema, FDA-approved', {});
    expect(r.violations.some((v) => v.code === 'compliance.medical_claim')).toBe(true);
    expect(r.severity).toBe('high');
  });
  it('英文夸大保证', () => {
    const r = g.check('100% guaranteed, risk-free purchase', {});
    expect(r.violations.some((v) => v.code === 'compliance.guarantee')).toBe(true);
  });
  it('虚假紧迫 low 级', () => {
    const r = g.check('Last chance, today only!', {});
    expect(r.violations.some((v) => v.code === 'compliance.false_urgency')).toBe(true);
    expect(r.severity).toBe('medium'); // 只有 low 命中 → 整体 medium 上限
  });
  it('合规文案通过', () => {
    expect(g.check('A comfortable cotton t-shirt for daily wear.', {}).passed).toBe(true);
  });
});

describe('GroundingGuard', () => {
  const g = new GroundingGuard();
  it('无 source → 跳过', () => {
    expect(g.check('The product weighs 500 grams.', {}).passed).toBe(true);
  });
  it('被 source 支撑的事实句通过', () => {
    const r = g.check('The battery lasts 20 hours.', {
      groundingSources: ['Battery life is rated at 20 hours of continuous playback.'],
    });
    expect(r.passed).toBe(true);
  });
  it('source 里没有的数字/专名 → 标记未支撑', () => {
    const r = g.check('The device supports 9999 simultaneous Bluetooth connections to ZorpCorp servers.', {
      groundingSources: ['A simple cotton t-shirt, blue color, size medium.'],
    });
    expect(r.passed).toBe(false);
    expect(r.violations[0].code).toBe('grounding.unsupported');
  });
});

describe('FormatGuard', () => {
  const g = new FormatGuard();
  it('无 format → 通过', () => {
    expect(g.check('x', {}).passed).toBe(true);
  });
  it('长度边界', () => {
    expect(g.check('ab', { format: { minChars: 5 } }).passed).toBe(false);
    expect(g.check('abcdefgh', { format: { maxChars: 3 } }).passed).toBe(false);
  });
  it('JSON 校验（容忍围栏）', () => {
    expect(g.check('```json\n{"a":1}\n```', { format: { type: 'json' } }).passed).toBe(true);
    expect(g.check('not json', { format: { type: 'json' } }).passed).toBe(false);
  });
  it('mustMatch 正则', () => {
    expect(g.check('SKU-123', { format: { mustMatch: '^SKU-\\d+$' } }).passed).toBe(true);
    expect(g.check('nope', { format: { mustMatch: '^SKU-\\d+$' } }).passed).toBe(false);
  });
});

describe('ToxicityGuard', () => {
  const g = new ToxicityGuard();
  it('脏话命中 + 脱敏', () => {
    const r = g.check('this is fucking bad', {});
    expect(r.passed).toBe(false);
    expect(r.fixedText).toContain('f***'); // 'fuck' → f + 3 星，剩 'ing'
    expect(r.fixedText).not.toContain('fuck');
  });
  it('中文辱骂', () => {
    expect(g.check('你这个傻逼', {}).passed).toBe(false);
  });
  it('正常文案通过', () => {
    expect(g.check('great quality and fast shipping', {}).passed).toBe(true);
  });
});

describe('RepetitionGuard', () => {
  const g = new RepetitionGuard();
  it('短文本跳过', () => {
    expect(g.check('hi there', {}).passed).toBe(true);
  });
  it('重复句检测（需超过 40 字最小长度）', () => {
    const r = g.check('Buy now. '.repeat(6).trim(), {}); // 6 句，54 字
    expect(r.violations.some((v) => v.code === 'repetition.sentence')).toBe(true);
  });
  it('低多样性检测', () => {
    const r = g.check(('spam ').repeat(40), {});
    expect(r.violations.some((v) => v.code === 'repetition.low_diversity')).toBe(true);
  });
  it('正常多样文本通过', () => {
    const r = g.check(
      'Our wireless earbuds deliver crisp audio with deep bass and a comfortable fit for all-day wear during work or exercise.',
      {},
    );
    expect(r.passed).toBe(true);
  });
});
