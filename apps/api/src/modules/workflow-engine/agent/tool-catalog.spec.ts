import { describe, it, expect } from 'vitest';
import { buildCatalog, formatCatalog, indexCatalog, missingRequiredParams, ActionLike, CatalogSource } from './tool-catalog';

function source(actions: ActionLike[]): CatalogSource {
  const byType = new Map(actions.map((a) => [a.type, a]));
  return { get: (t) => byType.get(t), list: () => actions };
}

const ACTIONS: ActionLike[] = [
  { type: 'knowledge_search', description: 'RAG 检索', paramsSchema: { query: { type: 'string', required: true }, top_k: { type: 'integer' } } },
  { type: 'llm_score', description: '打分', paramsSchema: { text: { type: 'string', required: true }, rubric: { type: 'string', required: true } } },
  { type: 'email_send', description: '发邮件', paramsSchema: { to: { type: 'string', required: true } } },
  { type: 'http_request', description: '外部 HTTP', paramsSchema: { url: { type: 'string', required: true } } },
  { type: 'agent_loop', description: 'agent', paramsSchema: { goal: { type: 'string', required: true } } },
  { type: 'parallel_map', description: 'map', paramsSchema: {} },
];

describe('buildCatalog', () => {
  it('default set excludes dangerous + non-agent tools', () => {
    const specs = buildCatalog(source(ACTIONS));
    const names = specs.map((s) => s.name).sort();
    expect(names).toEqual(['knowledge_search', 'llm_score']);
  });
  it('whitelist respected, unknown tools dropped', () => {
    const specs = buildCatalog(source(ACTIONS), ['knowledge_search', 'does_not_exist']);
    expect(specs.map((s) => s.name)).toEqual(['knowledge_search']);
  });
  it('keeps new actions out of the default set and honors an explicitly empty grant', () => {
    const updated = source([...ACTIONS, { type: 'new_registered_action', description: '', paramsSchema: {} }]);
    expect(buildCatalog(updated).map(s => s.name)).not.toContain('new_registered_action');
    expect(buildCatalog(updated, [])).toEqual([]);
    expect(buildCatalog(updated, ['knowledge_search', 'knowledge_search'])).toHaveLength(1);
  });
  it('keeps control flow out of the tool loop and requires explicit opt-in for PPC and image charges', () => {
    const names = ['ppc_autopilot_tick', 'image_generate', 'call_workflow', 'wait_event'];
    const registry = source(names.map(type => ({ type, description: '', paramsSchema: {} })));
    expect(buildCatalog(registry, names)).toEqual([]);
    expect(buildCatalog(registry, names, { allowDangerous: true }).map(s => s.name)).toEqual(['ppc_autopilot_tick', 'image_generate']);
  });
  it('dangerous tool blocked even if whitelisted, unless allowDangerous', () => {
    expect(buildCatalog(source(ACTIONS), ['email_send'])).toEqual([]);
    const allowed = buildCatalog(source(ACTIONS), ['email_send'], { allowDangerous: true });
    expect(allowed.map((s) => s.name)).toEqual(['email_send']);
  });
  it('non-agent tool always blocked (even whitelisted + allowDangerous)', () => {
    expect(buildCatalog(source(ACTIONS), ['parallel_map'], { allowDangerous: true })).toEqual([]);
  });
  it('normalizes param specs', () => {
    const [ks] = buildCatalog(source(ACTIONS), ['knowledge_search']);
    expect(ks.params.query).toEqual({ type: 'string', required: true, description: undefined });
    expect(ks.params.top_k).toEqual({ type: 'integer', required: false, description: undefined });
  });
});

describe('formatCatalog', () => {
  it('renders tools + params', () => {
    const out = formatCatalog(buildCatalog(source(ACTIONS), ['knowledge_search']));
    expect(out).toContain('knowledge_search: RAG 检索');
    expect(out).toContain('query (string, 必填)');
    expect(out).toContain('top_k (integer)');
  });
  it('empty catalog → helpful note', () => {
    expect(formatCatalog([])).toContain('没有可用工具');
  });
});

describe('missingRequiredParams', () => {
  const spec = buildCatalog(source(ACTIONS), ['llm_score'])[0];
  it('lists missing required fields', () => {
    expect(missingRequiredParams(spec, { text: 'x' }).sort()).toEqual(['rubric']);
  });
  it('empty when all present', () => {
    expect(missingRequiredParams(spec, { text: 'x', rubric: 'r' })).toEqual([]);
  });
  it('treats empty string / null as missing', () => {
    expect(missingRequiredParams(spec, { text: '', rubric: null }).sort()).toEqual(['rubric', 'text']);
  });
  it('undefined spec → no missing', () => {
    expect(missingRequiredParams(undefined, {})).toEqual([]);
  });
});

describe('indexCatalog', () => {
  it('builds a name→spec map', () => {
    const idx = indexCatalog(buildCatalog(source(ACTIONS)));
    expect(idx.get('knowledge_search')?.description).toBe('RAG 检索');
    expect(idx.has('email_send')).toBe(false);
  });
});
