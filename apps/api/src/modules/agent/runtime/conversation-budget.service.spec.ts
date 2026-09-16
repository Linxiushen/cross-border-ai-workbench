import { describe, it, expect } from 'vitest';
import { ConversationBudgetService } from './conversation-budget.service';

const svc = new ConversationBudgetService();

describe('ConversationBudgetService', () => {
  it('defaults 给合理上限', () => {
    const d = ConversationBudgetService.defaults();
    expect(d.maxSteps).toBeGreaterThan(0);
    expect(d.maxUsdCost).toBeGreaterThan(0);
    expect(d.warnAt).toBeGreaterThan(0);
    expect(d.warnAt).toBeLessThan(1);
  });

  it('newState 初始为 0', () => {
    const s = svc.newState('conv-1');
    expect(s.steps).toBe(0);
    expect(s.usdSpent).toBe(0);
    expect(s.warnedAt).toBeNull();
  });

  it('未超额 → 不停不警告', () => {
    const s = svc.newState('c');
    const check = svc.check(s, { maxSteps: 20, maxUsdCost: 2, warnAt: 0.8 });
    expect(check.shouldStop).toBe(false);
    expect(check.shouldWarn).toBe(false);
  });

  it('达到 maxSteps → stop=max_steps', () => {
    const s = svc.newState('c');
    s.steps = 20;
    const check = svc.check(s, { maxSteps: 20, maxUsdCost: 2, warnAt: 0.8 });
    expect(check.shouldStop).toBe(true);
    expect(check.stopReason).toBe('max_steps');
  });

  it('达到 maxUsdCost → stop=max_cost', () => {
    const s = svc.newState('c');
    s.usdSpent = 2.5;
    const check = svc.check(s, { maxSteps: 20, maxUsdCost: 2, warnAt: 0.8 });
    expect(check.shouldStop).toBe(true);
    expect(check.stopReason).toBe('max_cost');
  });

  it('过 warnAt 阈值 → shouldWarn（仅首次）', () => {
    const s = svc.newState('c');
    s.steps = 17; // 17/20 = 0.85 > 0.8
    const budget = { maxSteps: 20, maxUsdCost: 2, warnAt: 0.8 };
    const first = svc.check(s, budget);
    expect(first.shouldWarn).toBe(true);
    svc.markWarned(s);
    const second = svc.check(s, budget);
    expect(second.shouldWarn).toBe(false);
  });

  it('recordStep 累加步数与成本', () => {
    const s = svc.newState('c');
    const r = svc.recordStep(s, { model: 'claude-haiku-4-5-20251001', inputTokens: 1000, outputTokens: 500 });
    expect(s.steps).toBe(1);
    expect(r.addedUsd).toBeGreaterThan(0);
    expect(s.usdSpent).toBe(r.addedUsd);
  });

  it('opus 单步比 haiku 贵', () => {
    const a = svc.newState('a');
    const b = svc.newState('b');
    const opus = svc.recordStep(a, { model: 'claude-opus-4-7', inputTokens: 1000, outputTokens: 1000 });
    const haiku = svc.recordStep(b, { model: 'claude-haiku-4-5-20251001', inputTokens: 1000, outputTokens: 1000 });
    expect(opus.addedUsd).toBeGreaterThan(haiku.addedUsd);
  });

  it('未知 model 退回 sonnet 定价', () => {
    const s = svc.newState('c');
    const r = svc.recordStep(s, { model: 'unknown-model', inputTokens: 1000, outputTokens: 1000 });
    expect(r.addedUsd).toBeGreaterThan(0);
  });

  it('abortMessage 含原因文案', () => {
    const s = svc.newState('c');
    s.steps = 20;
    const budget = ConversationBudgetService.defaults();
    expect(svc.abortMessage('max_steps', s, budget)).toContain('步');
    expect(svc.abortMessage('max_cost', s, budget)).toContain('$');
  });
});
