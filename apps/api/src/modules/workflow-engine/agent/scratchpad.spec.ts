import { describe, it, expect } from 'vitest';
import { Scratchpad } from './scratchpad';

describe('Scratchpad', () => {
  it('starts empty', () => {
    const s = new Scratchpad();
    expect(s.length).toBe(0);
    expect(s.render()).toContain('还没有任何行动');
    expect(s.toolsUsed()).toEqual([]);
  });

  it('records steps with auto index + truncated observation', () => {
    const s = new Scratchpad(10);
    s.push({ thought: 't1', tool: 'knowledge_search', toolInput: { query: 'x' }, observation: 'y'.repeat(50) });
    const step = s.last()!;
    expect(step.index).toBe(1);
    expect(step.observation).toContain('+40 chars');
  });

  it('marks error observations with [ERROR]', () => {
    const s = new Scratchpad();
    s.push({ thought: 't', tool: 'foo', toolInput: {}, observation: 'boom', error: true });
    expect(s.last()!.observation).toContain('[ERROR] boom');
  });

  it('toolsUsed dedups preserving order, skips finish (null tool) steps', () => {
    const s = new Scratchpad();
    s.push({ thought: 'a', tool: 'knowledge_search', toolInput: {}, observation: 'r1' });
    s.push({ thought: 'b', tool: 'llm_score', toolInput: {}, observation: 'r2' });
    s.push({ thought: 'c', tool: 'knowledge_search', toolInput: {}, observation: 'r3' });
    s.push({ thought: 'd', tool: null, toolInput: null, observation: '(finish)' });
    expect(s.toolsUsed()).toEqual(['knowledge_search', 'llm_score']);
  });

  it('renders steps in ReAct format', () => {
    const s = new Scratchpad();
    s.push({ thought: 'need data', tool: 'knowledge_search', toolInput: { query: 'usb hub' }, observation: 'found 3 docs' });
    const r = s.render();
    expect(r).toContain('[第 1 步]');
    expect(r).toContain('思考: need data');
    expect(r).toContain('行动: knowledge_search');
    expect(r).toContain('观察: found 3 docs');
  });

  it('budget-trims to keep first step + recent steps', () => {
    const s = new Scratchpad(50, 200); // tiny render budget
    for (let i = 0; i < 20; i++) {
      s.push({ thought: `thought number ${i} with some length`, tool: 'knowledge_search', toolInput: { q: i }, observation: `observation ${i}` });
    }
    const r = s.render();
    expect(r).toContain('省略'); // omission marker present
    expect(r.length).toBeLessThan(800); // bounded well below the naive full render
  });

  it('export caps history to recent N', () => {
    const s = new Scratchpad();
    for (let i = 0; i < 30; i++) s.push({ thought: `t${i}`, tool: 'x', toolInput: {}, observation: 'o' });
    expect(s.export(20).length).toBe(20);
    expect(s.export(20)[0].index).toBe(11); // last 20 → indexes 11..30
    expect(s.all().length).toBe(30);
  });
});
