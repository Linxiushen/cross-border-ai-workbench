import { describe, expect, it, vi } from 'vitest';
import { AgentCapabilitiesService } from './agent-capabilities.service';

describe('AgentCapabilitiesService tenant-scoped metadata', () => {
  it('loads only the authenticated tenant connections and satisfies any-of tool requirements', async () => {
    const registry = { list: vi.fn(() => [{ name: 'web_search', description: 'Search', input_schema: { type: 'object', properties: {} } }]) };
    const dynamic = { toolsFor: vi.fn().mockResolvedValue([{ definition: { name: 'mcp_docs_lookup', description: 'Tenant docs', requiresApproval: true } }]) };
    const gateway = { list: vi.fn().mockResolvedValue([{ id: 'tenant-a-connection', enabled: true, hasApiKey: true }]) };
    const result = await new AgentCapabilitiesService(registry as any, dynamic as any, gateway as any).list('tenant-a');
    expect(dynamic.toolsFor).toHaveBeenCalledExactlyOnceWith('tenant-a');
    expect(gateway.list).toHaveBeenCalledExactlyOnceWith('tenant-a');
    expect(result.tools).toContainEqual({ name: 'mcp_docs_lookup', description: 'Tenant docs', requiresApproval: true, source: 'external' });
    expect(result.skills.find((s) => s.key === 'evidence-research')).toMatchObject({
      instructions: expect.stringContaining('禁止编造引用'),
      missingTools: [],
      dependencyStatus: expect.arrayContaining([
        { name: 'web-search-or-browser', status: 'configured' },
        { name: 'research-source', status: 'configured' },
      ]),
      readiness: { status: 'attention', blockers: [], warnings: expect.arrayContaining([expect.objectContaining({ code: 'model-toolCalling-unknown' })]) },
    });
    expect(JSON.stringify(result)).not.toContain('tenant-a-connection');
  });

  it('marks model-connection missing without pretending that a registered provider can run', async () => {
    const service = new AgentCapabilitiesService({ list: () => [] } as any, { toolsFor: async () => [] } as any, { list: async () => [] } as any);
    const result = await service.list('tenant-empty');
    const skill = result.skills.find((s) => s.key === 'code-review')!;
    expect(skill.executable).toBe(false);
    expect(skill.missingDependencies).toContain('model-connection');
    expect(skill.dependencyStatus).toContainEqual({ name: 'model-connection', status: 'missing' });
  });

  it('blocks an explicitly unsupported selected model but allows unknown capability with a warning', async () => {
    const connections = [{
      id: 'connection-a', enabled: true, health: 'ok', defaultModel: 'no-tools',
      modelCapabilities: [
        { modelId: 'no-tools', toolCalling: false, vision: false, toolCallingVerified: false, toolProbeStatus: 'untested' },
        { modelId: 'unknown', toolCalling: null, vision: null, toolCallingVerified: false, toolProbeStatus: 'untested' },
      ],
    }];
    const service = new AgentCapabilitiesService({ list: () => [] } as any, { toolsFor: async () => [] } as any, { list: async () => connections } as any);
    const unsupported = await service.getSkill('tenant-a', 'code-review', { connectionId: 'connection-a', modelId: 'no-tools' });
    expect(unsupported).toMatchObject({ executable: false, readiness: { status: 'blocked', blockers: [expect.objectContaining({ code: 'model-toolCalling' })] } });
    const unknown = await service.getSkill('tenant-a', 'code-review', { connectionId: 'connection-a', modelId: 'unknown' });
    expect(unknown).toMatchObject({ executable: true, readiness: { status: 'attention', warnings: [expect.objectContaining({ code: 'model-toolCalling-unknown' })] } });
  });

  it('accepts only the verified tool round-trip as ready and ignores failed connections when evaluating alternatives', async () => {
    const connections = [
      {
        id: 'failed', enabled: true, health: 'error', defaultModel: 'tools',
        modelCapabilities: [{ modelId: 'tools', toolCalling: true, vision: null, toolCallingVerified: true, toolProbeStatus: 'passed' }],
      },
      {
        id: 'healthy', enabled: true, health: 'ok', defaultModel: 'plain',
        modelCapabilities: [{ modelId: 'plain', toolCalling: false, vision: null, toolCallingVerified: false, toolProbeStatus: 'untested' }],
      },
    ];
    const service = new AgentCapabilitiesService({ list: () => [] } as any, { toolsFor: async () => [] } as any, { list: async () => connections } as any);
    const aggregate = await service.getSkill('tenant-a', 'code-review');
    expect(aggregate).toMatchObject({ executable: false, readiness: { blockers: [expect.objectContaining({ code: 'model-toolCalling' })] } });
    const verified = await service.getSkill('tenant-a', 'code-review', { connectionId: 'failed', modelId: 'tools' });
    expect(verified).toMatchObject({ executable: false, readiness: { blockers: [expect.objectContaining({ code: 'model-connection-health' })] } });
  });

  it('blocks a model whose real tool round-trip failed even when generation health is ok', async () => {
    const connections = [{
      id: 'connection-a', enabled: true, health: 'ok', defaultModel: 'probe-failed',
      modelCapabilities: [{ modelId: 'probe-failed', toolCalling: true, vision: null, toolCallingVerified: false, toolProbeStatus: 'failed' }],
    }];
    const service = new AgentCapabilitiesService({ list: () => [] } as any, { toolsFor: async () => [] } as any, { list: async () => connections } as any);
    const result = await service.getSkill('tenant-a', 'code-review', { connectionId: 'connection-a', modelId: 'probe-failed' });
    expect(result).toMatchObject({
      executable: false,
      readiness: { status: 'blocked', blockers: [expect.objectContaining({ code: 'model-toolCalling-probe', message: expect.stringContaining('重新测试或切换模型') })] },
    });
  });

  it('evaluates the default model unless a different model is explicitly selected', async () => {
    const connections = [{
      id: 'connection-a', enabled: true, health: 'ok', defaultModel: 'default-without-tools',
      modelCapabilities: [
        { modelId: 'default-without-tools', toolCalling: false, vision: null, toolCallingVerified: false, toolProbeStatus: 'untested' },
        { modelId: 'verified-tools', toolCalling: true, vision: null, toolCallingVerified: true, toolProbeStatus: 'passed' },
      ],
    }];
    const service = new AgentCapabilitiesService({ list: () => [] } as any, { toolsFor: async () => [] } as any, { list: async () => connections } as any);
    const defaultSelection = await service.getSkill('tenant-a', 'code-review', { connectionId: 'connection-a' });
    expect(defaultSelection).toMatchObject({ executable: false, readiness: { blockers: [expect.objectContaining({ code: 'model-toolCalling' })] } });
    const explicitSelection = await service.getSkill('tenant-a', 'code-review', { connectionId: 'connection-a', modelId: 'verified-tools' });
    expect(explicitSelection).toMatchObject({ executable: true, directRunAvailable: true, readiness: { status: 'ready', blockers: [], warnings: [] } });
  });

  it('explains why reserved catalog slots cannot run', async () => {
    const service = new AgentCapabilitiesService({ list: () => [] } as any, { toolsFor: async () => [] } as any, { list: async () => [] } as any);
    const reserved = await service.getSkill('tenant-a', 'skill_01');
    expect(reserved).toMatchObject({
      executable: false,
      directRunAvailable: false,
      missingDependencies: ['reserved'],
      readiness: { status: 'blocked', blockers: [{ code: 'reserved', message: expect.any(String) }], warnings: [] },
    });
  });
});
