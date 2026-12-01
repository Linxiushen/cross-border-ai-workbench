import { describe, expect, it } from 'vitest';
import { AGENT_PROFILES, permittedDefinitions, resolveAgentSelection } from './agent-profiles';
import { getSkill } from '../skills/skill-catalog';
import { BadRequestException } from '@nestjs/common';

const definitions = ['web_search', 'ssh_run', 'chart_generate', 'spawn_subagent', 'mcp_docs_lookup'].map((name) => ({ name, description: name, input_schema: { type: 'object' as const, properties: {} } }));
const external = new Set(['mcp_docs_lookup']);
const names = (profile: string, skills: string[] = []) => permittedDefinitions(definitions, resolveAgentSelection(profile, skills), external).map((d) => d.name);

describe('Agent capability grants', () => {
  it('defines seven distinct professional roles with bounded execution and actual tool grants', () => {
    expect(AGENT_PROFILES.map((p) => p.id)).toEqual(['general', 'research', 'coding', 'content', 'analysis', 'creative', 'coordinator']);
    expect(AGENT_PROFILES.every((p) => p.instructions.length > 20 && p.maxSteps <= 16)).toBe(true);
    expect(names('content')).not.toContain('ssh_run');
    expect(names('analysis')).not.toContain('web_search');
    expect(names('creative')).not.toContain('spawn_subagent');
  });
  it('rejects unknown profiles, reserved skills, duplicates and more than four skills', () => {
    expect(() => resolveAgentSelection('admin')).toThrow();
    expect(() => resolveAgentSelection('general', ['skill_01'])).toThrow();
    expect(() => resolveAgentSelection('general', ['not-a-skill'])).toThrow();
    expect(() => resolveAgentSelection('general', ['localization', 'localization'])).toThrow();
    expect(() => resolveAgentSelection('general', ['a', 'b', 'c', 'd', 'e'])).toThrow();
  });
  it.each([null, 'code-review', {}, 1, true, [null], [undefined], [{}], [1]].map((value) => ({ value })))('rejects non-array or non-string skill selections with a controlled 400 (%j)', ({ value }) => {
    expect(() => resolveAgentSelection('general', value as any)).toThrow(BadRequestException);
  });
  it('keeps omitted and undefined skill selection equivalent to the empty array', () => {
    expect(resolveAgentSelection('general').skills).toEqual([]);
    expect(resolveAgentSelection('general', undefined).skills).toEqual([]);
  });
  it('injects real versioned skill content with traceable source and license', () => {
    const selection = resolveAgentSelection('coding', ['code-review']);
    const skill = getSkill('code-review')!;
    expect(selection.instructions).toContain(skill.instructions);
    expect(skill.sourceUrl).toContain('Linxiushen/cross-border-ai-workbench');
    expect(skill.license).toBe('MIT');
  });
  it('intersects profile and every selected skill, never unions privileges', () => {
    expect(names('content', ['code-review'])).toEqual(['web_search']);
    expect(names('coding', ['code-review', 'localization'])).toEqual(['web_search']);
    expect(names('analysis', ['content-brief'])).toEqual([]);
    expect(names('coordinator', ['code-review'])).not.toContain('spawn_subagent');
  });
  it('permits connected external tools only when the profile and every skill allow them', () => {
    expect(names('research', ['evidence-research'])).toContain('mcp_docs_lookup');
    expect(names('coding', ['code-review'])).toContain('mcp_docs_lookup');
    expect(names('content', ['evidence-research'])).not.toContain('mcp_docs_lookup');
    expect(names('research', ['evidence-research', 'decision-memo'])).not.toContain('mcp_docs_lookup');
    expect(names('general', ['localization'])).not.toContain('mcp_docs_lookup');
  });
  it('does not grant a similarly named external tool that is absent from the tenant list', () => {
    const result = permittedDefinitions([...definitions, { ...definitions[0], name: 'mcp_other_tenant_secret' }], resolveAgentSelection('research', ['evidence-research']), external);
    expect(result.map((d) => d.name)).not.toContain('mcp_other_tenant_secret');
  });
});
