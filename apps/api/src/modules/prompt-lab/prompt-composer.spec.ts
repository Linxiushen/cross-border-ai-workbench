import { describe, it, expect } from 'vitest';
import { PromptComposerService } from './prompt-composer.service';
import { TemplateEngineService } from './template-engine.service';

function makeComposer() {
  return new PromptComposerService(new TemplateEngineService());
}

describe('PromptComposer — 分段组装', () => {
  it('按 canonical 顺序排列（role 在 output_format 前）', () => {
    const c = makeComposer();
    const r = c.compose({
      sections: [
        { tag: 'output_format', template: 'JSON only' },
        { tag: 'role', template: 'You are a bot' },
      ],
    });
    expect(r.system.indexOf('You are a bot')).toBeLessThan(r.system.indexOf('JSON only'));
  });

  it('XML 包裹各段', () => {
    const c = makeComposer();
    const r = c.compose({ sections: [{ tag: 'role', template: 'hi' }] });
    expect(r.system).toBe('<role>\nhi\n</role>');
  });

  it('wrap=false 不包裹', () => {
    const c = makeComposer();
    const r = c.compose({ sections: [{ tag: 'role', template: 'hi' }], wrap: false });
    expect(r.system).toBe('hi');
  });

  it('enabled=false 的段被跳过 (ablation)', () => {
    const c = makeComposer();
    const r = c.compose({
      sections: [
        { tag: 'role', template: 'keep' },
        { tag: 'context', template: 'drop', enabled: false },
      ],
    });
    expect(r.system).not.toContain('drop');
    expect(r.sections.find((s) => s.tag === 'context')!.skipped).toBe(true);
  });

  it('渲染后为空的段不留空标签', () => {
    const c = makeComposer();
    const r = c.compose({
      sections: [{ tag: 'context', template: '{{#if x}}data{{/if}}' }],
      data: { x: false },
    });
    expect(r.system).toBe('');
    expect(r.sections[0].skipped).toBe(true);
  });

  it('模板变量插值进段', () => {
    const c = makeComposer();
    const r = c.compose({
      sections: [{ tag: 'objective', template: 'Sell {{product}}' }],
      data: { product: 'earbuds' },
    });
    expect(r.system).toContain('Sell earbuds');
  });

  it('totalTokens / 每段 token 归因', () => {
    const c = makeComposer();
    const r = c.compose({ sections: [{ tag: 'role', template: 'abcdefgh' }] });
    expect(r.totalTokens).toBeGreaterThan(0);
    expect(r.sections[0].tokens).toBeGreaterThan(0);
  });
});

describe('PromptComposer — token 预算裁剪', () => {
  it('超预算时先丢 few_shot', () => {
    const c = makeComposer();
    const spec = {
      sections: [
        { tag: 'role', template: 'R'.repeat(40) },
        { tag: 'few_shot', template: 'F'.repeat(400) },
      ],
    };
    const full = c.compose(spec);
    const trimmed = c.composeWithinBudget(spec, 30);
    expect(trimmed.totalTokens).toBeLessThan(full.totalTokens);
    expect(trimmed.system).not.toContain('FFFF');
  });

  it('预算充足时不动', () => {
    const c = makeComposer();
    const spec = { sections: [{ tag: 'role', template: 'hi' }] };
    const r = c.composeWithinBudget(spec, 10000);
    expect(r.system).toContain('hi');
  });

  it('丢完可选段仍超 → 截断 context', () => {
    const c = makeComposer();
    const spec = {
      sections: [
        { tag: 'role', template: 'R' },
        { tag: 'context', template: 'C'.repeat(2000) },
      ],
    };
    const r = c.composeWithinBudget(spec, 20);
    expect(r.system).toContain('truncated');
  });
});
