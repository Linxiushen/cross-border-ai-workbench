import { describe, it, expect } from 'vitest';
import { WorkflowValidatorService } from './workflow-validator.service';
import { WorkflowDefinition } from './types';

// 假 registry:提供几个 action 的 type + paramsSchema
const fakeRegistry = {
  list: () => [
    { type: 'http_request', paramsSchema: { url: { type: 'string', required: true } } },
    { type: 'branch', paramsSchema: { expr: { type: 'string', required: true } } },
    { type: 'transform', paramsSchema: { input: { type: 'any', required: true }, operations: { type: 'array', required: true } } },
    { type: 'llm_generate', paramsSchema: { prompt: { type: 'string', required: true } } },
  ],
} as any;

const V = () => new WorkflowValidatorService(fakeRegistry);

function def(nodes: any[], edges: any[] = []): WorkflowDefinition {
  return { nodes, edges } as any;
}

describe('WorkflowValidator — structural', () => {
  it('empty → error', () => {
    const r = V().validate(def([]));
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('empty');
  });

  it('valid simple workflow → ok', () => {
    const r = V().validate(def(
      [
        { id: 'a', type: 'http_request', params: { url: 'https://x' } },
        { id: 'b', type: 'transform', params: { input: '{{a.outputs.body}}', operations: [] } },
      ],
      [{ from: 'a', to: 'b' }],
    ));
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('duplicate id → error', () => {
    const r = V().validate(def([
      { id: 'a', type: 'http_request', params: { url: 'x' } },
      { id: 'a', type: 'http_request', params: { url: 'y' } },
    ]));
    expect(r.errors.some((e) => e.code === 'dup_id')).toBe(true);
  });

  it('dangling edge → error', () => {
    const r = V().validate(def([{ id: 'a', type: 'http_request', params: { url: 'x' } }], [{ from: 'a', to: 'ghost' }]));
    expect(r.errors.some((e) => e.code === 'dangling_edge')).toBe(true);
  });

  it('self loop → error', () => {
    const r = V().validate(def([{ id: 'a', type: 'http_request', params: { url: 'x' } }], [{ from: 'a', to: 'a' }]));
    expect(r.errors.some((e) => e.code === 'self_loop')).toBe(true);
  });

  it('cycle → error', () => {
    const r = V().validate(def(
      [
        { id: 'a', type: 'http_request', params: { url: 'x' } },
        { id: 'b', type: 'http_request', params: { url: 'y' } },
      ],
      [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
    ));
    expect(r.errors.some((e) => e.code === 'cycle')).toBe(true);
  });
});

describe('WorkflowValidator — node params', () => {
  it('unknown type → error', () => {
    const r = V().validate(def([{ id: 'a', type: 'frobnicate', params: {} }]));
    expect(r.errors.some((e) => e.code === 'unknown_type')).toBe(true);
  });

  it('known special type loop_until is accepted', () => {
    const r = V().validate(def([{ id: 'a', type: 'loop_until', params: {} }]));
    expect(r.errors.some((e) => e.code === 'unknown_type')).toBe(false);
  });

  it('missing required param → error', () => {
    const r = V().validate(def([{ id: 'a', type: 'http_request', params: {} }]));
    expect(r.errors.some((e) => e.code === 'missing_param')).toBe(true);
  });

  it('bad template expression → error', () => {
    const r = V().validate(def([{ id: 'a', type: 'http_request', params: { url: '{{ %%% }}' } }]));
    expect(r.errors.some((e) => e.code === 'bad_template')).toBe(true);
  });

  it('bad raw expr param (branch.expr) → error', () => {
    const r = V().validate(def([{ id: 'a', type: 'branch', params: { expr: 'a >' } }]));
    expect(r.errors.some((e) => e.code === 'bad_expr')).toBe(true);
  });
});

describe('WorkflowValidator — edges + warnings', () => {
  it('bad edge.when → error', () => {
    const r = V().validate(def(
      [
        { id: 'a', type: 'http_request', params: { url: 'x' } },
        { id: 'b', type: 'http_request', params: { url: 'y' } },
      ],
      [{ from: 'a', to: 'b', when: '@@@' }],
    ));
    expect(r.errors.some((e) => e.code === 'bad_when')).toBe(true);
  });

  it('orphan node → warning', () => {
    const r = V().validate(def([
      { id: 'a', type: 'http_request', params: { url: 'x' } },
      { id: 'b', type: 'http_request', params: { url: 'y' } },
    ]));
    expect(r.warnings.some((w) => w.code === 'orphan')).toBe(true);
  });

  it('unknown upstream ref → warning', () => {
    const r = V().validate(def([
      { id: 'a', type: 'http_request', params: { url: '{{ ghost.outputs.x }}' } },
    ]));
    expect(r.warnings.some((w) => w.code === 'unknown_ref')).toBe(true);
  });

  it('known ref + inputs do not warn', () => {
    const r = V().validate(def(
      [
        { id: 'a', type: 'http_request', params: { url: 'https://x' } },
        { id: 'b', type: 'http_request', params: { url: '{{ a.outputs.next }}{{ inputs.suffix }}' } },
      ],
      [{ from: 'a', to: 'b' }],
    ));
    expect(r.warnings.some((w) => w.code === 'unknown_ref')).toBe(false);
  });

  it('unknown function → warning', () => {
    const r = V().validate(def([{ id: 'a', type: 'branch', params: { expr: 'frobnicate(1) > 0' } }]));
    expect(r.warnings.some((w) => w.code === 'unknown_fn')).toBe(true);
  });
});
