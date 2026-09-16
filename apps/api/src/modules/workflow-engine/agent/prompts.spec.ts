import { describe, it, expect } from 'vitest';
import {
  ReactDecisionSchema, PlanSchema, RouteSchema, ReflectSchema,
  buildReactSystem, buildReactUser, buildForceFinishUser,
  buildPlanUser, buildRouteUser, buildReflectUser,
} from './prompts';
import { Scratchpad } from './scratchpad';
import { ToolSpec } from './agent-types';

const tools: ToolSpec[] = [
  { name: 'knowledge_search', description: 'RAG 检索', params: { query: { type: 'string', required: true } } },
];

describe('schemas', () => {
  it('ReactDecisionSchema accepts use_tool + finish shapes', () => {
    expect(ReactDecisionSchema.safeParse({ thought: 't', action: 'use_tool', tool: 'x', tool_input_json: '{}' }).success).toBe(true);
    expect(ReactDecisionSchema.safeParse({ thought: 't', action: 'finish', answer: 'a' }).success).toBe(true);
    expect(ReactDecisionSchema.safeParse({ thought: 't', action: 'jump' }).success).toBe(false);
  });
  it('PlanSchema requires ≥1 step', () => {
    expect(PlanSchema.safeParse({ rationale: 'r', steps: [] }).success).toBe(false);
    expect(PlanSchema.safeParse({ rationale: 'r', steps: [{ title: 't', detail: 'd' }] }).success).toBe(true);
  });
  it('RouteSchema clamps confidence range', () => {
    expect(RouteSchema.safeParse({ route: 'a', confidence: 1.5, reason: 'r' }).success).toBe(false);
    expect(RouteSchema.safeParse({ route: 'a', confidence: 0.5, reason: 'r' }).success).toBe(true);
  });
  it('ReflectSchema requires the four fields', () => {
    expect(ReflectSchema.safeParse({ critique: 'c', changed: true, revised: 'r', issues: [] }).success).toBe(true);
    expect(ReflectSchema.safeParse({ critique: 'c', changed: true, revised: 'r' }).success).toBe(false);
  });
});

describe('ReAct prompt builders', () => {
  it('system mentions ReAct contract + tool count', () => {
    const sys = buildReactSystem({ toolCount: 3 });
    expect(sys).toContain('use_tool');
    expect(sys).toContain('finish');
    expect(sys).toContain('3 个工具');
  });
  it('system honors custom role', () => {
    expect(buildReactSystem({ role: '选品专家', toolCount: 1 })).toContain('选品专家');
  });
  it('user prompt includes goal, tools, scratchpad', () => {
    const sp = new Scratchpad();
    sp.push({ thought: '查过了', tool: 'knowledge_search', toolInput: { query: 'x' }, observation: 'got it' });
    const u = buildReactUser({ goal: '选品', tools, scratchpad: sp, context: '预算 50 USD' });
    expect(u).toContain('# 目标');
    expect(u).toContain('选品');
    expect(u).toContain('# 背景信息');
    expect(u).toContain('预算 50 USD');
    expect(u).toContain('knowledge_search');
    expect(u).toContain('got it');
  });
  it('force-finish prompt forbids more tools', () => {
    const u = buildForceFinishUser({ goal: 'g', scratchpad: new Scratchpad() });
    expect(u).toContain('不能再调用工具');
  });
});

describe('other prompt builders', () => {
  it('plan user includes maxSteps constraint + tools when provided', () => {
    const u = buildPlanUser({ goal: 'g', maxSteps: 4, tools });
    expect(u).toContain('最多 4 步');
    expect(u).toContain('knowledge_search');
  });
  it('route user lists routes + input', () => {
    const u = buildRouteUser({ input: '我要退货', routes: [{ name: 'refund', description: '退款' }, { name: 'other' }] });
    expect(u).toContain('refund: 退款');
    expect(u).toContain('我要退货');
  });
  it('reflect user includes goal + rubric when provided', () => {
    const u = buildReflectUser({ content: '稿子', goal: '转化率', rubric: '简洁' });
    expect(u).toContain('# 原始目标');
    expect(u).toContain('转化率');
    expect(u).toContain('# 审查标准');
    expect(u).toContain('稿子');
  });
});
