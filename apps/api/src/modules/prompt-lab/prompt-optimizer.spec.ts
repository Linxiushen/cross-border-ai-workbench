import { describe, it, expect } from 'vitest';
import { PromptOptimizerService, OptimizeCase, Runner } from './prompt-optimizer.service';
import { TemplateEngineService } from './template-engine.service';

function makeOpt() {
  return new PromptOptimizerService(new TemplateEngineService());
}

describe('PromptOptimizer — 变异算子', () => {
  it('add_cot 追加 step by step', () => {
    const o = makeOpt();
    expect(o.mutate('Do X', 'add_cot')).toContain('step by step');
  });

  it('add_persona 前置角色', () => {
    const o = makeOpt();
    expect(o.mutate('Do X', 'add_persona').startsWith('You are')).toBe(true);
  });

  it('tighten 删礼貌冗词 + 折叠空格', () => {
    const o = makeOpt();
    const out = o.mutate('Please just simply do   this', 'tighten');
    expect(out).not.toMatch(/\b(please|just|simply)\b/i);
    expect(out).not.toContain('  ');
  });

  it('emphasize 给命令式行加 IMPORTANT', () => {
    const o = makeOpt();
    const out = o.mutate('You must never lie\nbe nice', 'emphasize');
    expect(out).toContain('IMPORTANT:');
  });

  it('变异是幂等可重现的（同输入同输出）', () => {
    const o = makeOpt();
    expect(o.mutate('Do X', 'add_format')).toBe(o.mutate('Do X', 'add_format'));
  });
});

describe('PromptOptimizer — 打分', () => {
  it('mustContain 全含满分', () => {
    const o = makeOpt();
    const tc: OptimizeCase = { input: 'q', mustContain: ['a', 'b'] };
    expect(o.scoreCase('a b c', tc)).toBe(1);
    expect(o.scoreCase('a only', tc)).toBe(0.5);
  });

  it('mustNotContain 命中扣分', () => {
    const o = makeOpt();
    const tc: OptimizeCase = { input: 'q', mustNotContain: ['bad'] };
    expect(o.scoreCase('good', tc)).toBe(1);
    expect(o.scoreCase('bad', tc)).toBe(0);
  });

  it('regex matches', () => {
    const o = makeOpt();
    const tc: OptimizeCase = { input: 'q', matches: '^\\d{3}$' };
    expect(o.scoreCase('123', tc)).toBe(1);
    expect(o.scoreCase('12', tc)).toBe(0);
  });

  it('无断言 → 非空输出得 1', () => {
    const o = makeOpt();
    expect(o.scoreCase('anything', { input: 'q' })).toBe(1);
    expect(o.scoreCase('', { input: 'q' })).toBe(0);
  });

  it('customScore 优先且 clamp 到 0..1', () => {
    const o = makeOpt();
    expect(o.scoreCase('x', { input: 'q', customScore: () => 5 })).toBe(1);
    expect(o.scoreCase('x', { input: 'q', customScore: () => -3 })).toBe(0);
    expect(o.scoreCase('x', { input: 'q', customScore: () => NaN })).toBe(0);
  });
});

describe('PromptOptimizer — 端到端 optimize', () => {
  it('挑出能让 runner 命中断言的变体', async () => {
    const o = makeOpt();
    // runner 只有在 prompt 含 "step by step" 时才输出 "ANSWER"
    const runner: Runner = (prompt) => (prompt.includes('step by step') ? 'ANSWER ok' : 'meh');
    const cases: OptimizeCase[] = [{ input: 'solve 2+2', mustContain: ['ANSWER'] }];
    const report = await o.optimize('Compute: {{input}}', cases, runner, { operators: ['add_cot', 'tighten'] });

    expect(report.baseline.avgScore).toBe(0); // 基线没 step by step
    expect(report.winner.avgScore).toBe(1); // add_cot 变体命中
    expect(report.winner.origin).toBe('add_cot');
    expect(report.improvement).toBe(1);
  });

  it('leaderboard 按分降序', async () => {
    const o = makeOpt();
    const runner: Runner = (prompt) => (prompt.length > 20 ? 'good' : 'x');
    const cases: OptimizeCase[] = [{ input: 'q', mustContain: ['good'] }];
    const report = await o.optimize('short {{input}}', cases, runner);
    for (let i = 1; i < report.leaderboard.length; i++) {
      expect(report.leaderboard[i - 1].avgScore).toBeGreaterThanOrEqual(report.leaderboard[i].avgScore);
    }
  });

  it('baseline 始终在结果里', async () => {
    const o = makeOpt();
    const report = await o.optimize('{{input}}', [{ input: 'q' }], () => 'x');
    expect(report.baseline.origin).toBe('baseline');
    expect(report.leaderboard.some((c) => c.origin === 'baseline')).toBe(true);
  });

  it('variants 上限被尊重', async () => {
    const o = makeOpt();
    const report = await o.optimize('{{input}}', [{ input: 'q' }], () => 'x', { variants: 2 });
    // baseline + 最多 2 变体
    expect(report.leaderboard.length).toBeLessThanOrEqual(3);
  });

  it('runner 抛错不崩溃，记 0 分', async () => {
    const o = makeOpt();
    const runner: Runner = () => {
      throw new Error('boom');
    };
    const report = await o.optimize('{{input}}', [{ input: 'q', mustContain: ['z'] }], runner);
    expect(report.baseline.avgScore).toBe(0);
  });
});
