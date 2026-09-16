import { describe, it, expect } from 'vitest';
import { planExecution, resolveTemplate, evalCondition, WorkflowDefinition, ActionContext } from './types';

function ctx(upstream: Record<string, any> = {}, runInputs: Record<string, any> = {}): ActionContext {
  return { tenantId: 't', userId: 'u', runId: 'r', nodeId: 'n', upstream, runInputs };
}

describe('planExecution — 拓扑分层', () => {
  it('线性链分成单节点层', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'a', type: 'noop', params: {} }, { id: 'b', type: 'noop', params: {} }, { id: 'c', type: 'noop', params: {} }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    };
    const plan = planExecution(def);
    expect(plan.layers).toEqual([['a'], ['b'], ['c']]);
  });

  it('并行节点在同一层', () => {
    const def: WorkflowDefinition = {
      nodes: [
        { id: 'root', type: 'noop', params: {} },
        { id: 'x', type: 'noop', params: {} },
        { id: 'y', type: 'noop', params: {} },
        { id: 'join', type: 'noop', params: {} },
      ],
      edges: [
        { from: 'root', to: 'x' }, { from: 'root', to: 'y' },
        { from: 'x', to: 'join' }, { from: 'y', to: 'join' },
      ],
    };
    const plan = planExecution(def);
    expect(plan.layers[0]).toEqual(['root']);
    expect(plan.layers[1].sort()).toEqual(['x', 'y']);
    expect(plan.layers[2]).toEqual(['join']);
  });

  it('无边时所有节点在第一层', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'a', type: 'noop', params: {} }, { id: 'b', type: 'noop', params: {} }],
      edges: [],
    };
    const plan = planExecution(def);
    expect(plan.layers[0].sort()).toEqual(['a', 'b']);
  });

  it('检测环并抛错', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'a', type: 'noop', params: {} }, { id: 'b', type: 'noop', params: {} }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
    };
    expect(() => planExecution(def)).toThrow(/cycle/);
  });

  it('边引用未知节点抛错', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'a', type: 'noop', params: {} }],
      edges: [{ from: 'a', to: 'ghost' }],
    };
    expect(() => planExecution(def)).toThrow(/unknown node/);
  });

  it('parents/children 映射正确', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'a', type: 'noop', params: {} }, { id: 'b', type: 'noop', params: {} }],
      edges: [{ from: 'a', to: 'b' }],
    };
    const plan = planExecution(def);
    expect(plan.parents.get('b')).toEqual(['a']);
    expect(plan.children.get('a')).toEqual(['b']);
    expect(plan.parents.get('a')).toEqual([]);
  });
});

describe('resolveTemplate — {{...}} 模板替换', () => {
  it('替换 upstream 字段', () => {
    const c = ctx({ step1: { outputs: { url: 'https://x.com' } } });
    expect(resolveTemplate('{{step1.outputs.url}}', c)).toBe('https://x.com');
  });

  it('替换 inputs 字段', () => {
    const c = ctx({}, { keyword: 'wireless earbuds' });
    expect(resolveTemplate('search {{inputs.keyword}}', c)).toBe('search wireless earbuds');
  });

  it('嵌套数组索引', () => {
    const c = ctx({ s: { outputs: { items: [{ name: 'first' }, { name: 'second' }] } } });
    expect(resolveTemplate('{{s.outputs.items.1.name}}', c)).toBe('second');
  });

  it('缺失路径(整串模板)返回 undefined', () => {
    const c = ctx({});
    // 升级后:整串模板保留类型,缺失 → undefined(混排文本时才回退空串)
    expect(resolveTemplate('{{nope.x.y}}', c)).toBeUndefined();
    expect(resolveTemplate('v={{nope.x.y}}', c)).toBe('v=');
  });

  it('递归处理对象与数组(整串模板保留类型)', () => {
    const c = ctx({ s: { outputs: { v: 42 } } });
    const out = resolveTemplate({ a: '{{s.outputs.v}}', b: ['{{s.outputs.v}}', 'static'] }, c);
    expect(out).toEqual({ a: 42, b: [42, 'static'] });
  });

  it('object 值:整串模板保留对象类型', () => {
    const c = ctx({ s: { outputs: { obj: { x: 1 } } } });
    expect(resolveTemplate('{{s.outputs.obj}}', c)).toEqual({ x: 1 });
    // 混排文本时才 JSON 序列化
    expect(resolveTemplate('o={{s.outputs.obj}}', c)).toBe('o={"x":1}');
  });

  it('非字符串原样返回', () => {
    const c = ctx();
    expect(resolveTemplate(123, c)).toBe(123);
    expect(resolveTemplate(true, c)).toBe(true);
    expect(resolveTemplate(null, c)).toBe(null);
  });
});

describe('evalCondition — 安全 boolean 求值', () => {
  it('空表达式默认 true', () => {
    expect(evalCondition(undefined, ctx())).toBe(true);
    expect(evalCondition('', ctx())).toBe(true);
  });

  it('字面比较', () => {
    expect(evalCondition('1 == 1', ctx())).toBe(true);
    expect(evalCondition('1 == 2', ctx())).toBe(false);
  });

  it('模板替换后比较', () => {
    const c = ctx({ b: { outputs: { value: 'true' } } });
    expect(evalCondition('{{b.outputs.value}} == true', c)).toBe(true);
  });

  it('逻辑运算', () => {
    expect(evalCondition('1 == 1 && 2 == 2', ctx())).toBe(true);
    expect(evalCondition('1 == 1 || 2 == 3', ctx())).toBe(true);
    expect(evalCondition('!(1 == 2)', ctx())).toBe(true);
  });

  it('非法字符 fallback true（不抛）', () => {
    // 含分号/反引号等危险字符 → 安全 fallback
    expect(evalCondition('process.exit(1)', ctx())).toBe(true);
  });

  it('数值比较', () => {
    const c = ctx({ r: { outputs: { count: 15 } } });
    expect(evalCondition('{{r.outputs.count}} > 10', c)).toBe(true);
    expect(evalCondition('{{r.outputs.count}} < 10', c)).toBe(false);
  });
});
