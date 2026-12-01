import { Injectable, NotFoundException } from '@nestjs/common';
import { MCPRegistry } from '../../mcp/mcp.registry';
import { DynamicToolsService } from '../agent/runtime/dynamic-tools.service';
import type { ModelCapabilities } from '../model-gateway/model-capabilities';
import { ModelGatewayService } from '../model-gateway/model-gateway.service';
import { getSkill, listSkills, SkillDef, toPublicSkill } from '../skills/skill-catalog';
import { AGENT_PROFILES } from './agent-profiles';

type DependencyStatus = 'missing' | 'configured' | 'verified' | 'not-verified' | 'requires-input' | 'unsupported';
type ReadinessIssue = { code: string; message: string; setupPath?: string };
type PublicConnection = {
  id: string;
  enabled: boolean;
  health: 'untested' | 'ok' | 'error';
  defaultModel?: string | null;
  modelCapabilities?: Array<ModelCapabilities & { modelId: string }>;
};
export interface CapabilitySelection { connectionId?: string; modelId?: string }

@Injectable()
export class AgentCapabilitiesService {
  constructor(private readonly registry: MCPRegistry, private readonly dynamic: DynamicToolsService, private readonly gateway: ModelGatewayService) {}

  async list(tenantId: string, selection: CapabilitySelection = {}) {
    const context = await this.context(tenantId);
    return {
      profiles: AGENT_PROFILES.map(({ instructions, ...profile }) => {
        const availableToolNames = profile.toolNames.filter((name) => context.toolNames.has(name));
        return {
          ...profile, availableToolNames, source: 'builtin', license: 'MIT',
          readiness: context.enabledConnections.length ? (context.enabledConnections.some((connection) => connection.health === 'ok') ? 'ready' : 'attention') : 'blocked',
          missingDependencies: context.enabledConnections.length ? [] : ['model-connection'],
        };
      }),
      skills: listSkills().map((skill) => this.describeSkill(skill, context, selection)),
      tools: context.tools,
    };
  }

  async getSkill(tenantId: string, key: string, selection: CapabilitySelection = {}) {
    const skill = getSkill(key);
    if (!skill) throw new NotFoundException('skill not found');
    return this.describeSkill(skill, await this.context(tenantId), selection);
  }

  private async context(tenantId: string) {
    const [external, rawConnections] = await Promise.all([this.dynamic.toolsFor(tenantId), this.gateway.list(tenantId)]);
    const tools = [
      ...this.registry.list().map((tool) => ({ name: tool.name, description: tool.description, requiresApproval: !!tool.requiresApproval, source: 'builtin' as const })),
      ...external.map(({ definition: tool }) => ({ name: tool.name, description: tool.description, requiresApproval: !!tool.requiresApproval, source: 'external' as const })),
    ];
    return {
      tools,
      toolNames: new Set(tools.map((tool) => tool.name)),
      enabledConnections: (rawConnections as PublicConnection[]).filter((connection) => connection.enabled),
    };
  }

  private describeSkill(
    skill: SkillDef,
    context: Awaited<ReturnType<AgentCapabilitiesService['context']>>,
    selection: CapabilitySelection,
  ) {
    if (skill.status !== 'active') {
      return {
        ...toPublicSkill(skill),
        missingTools: [],
        missingToolGroups: [],
        missingDependencies: ['reserved'],
        dependencyStatus: [],
        readiness: {
          status: 'blocked' as const,
          blockers: [{ code: 'reserved', message: '该目录入口尚未配置经过评审的技能内容' }],
          warnings: [],
        },
        executable: false,
        directRunAvailable: false,
      };
    }
    const blockers: ReadinessIssue[] = [];
    const warnings: ReadinessIssue[] = [];
    const missingToolGroups = (skill.toolRequirements ?? []).filter((requirement) => !requirement.anyOf.some((name) => context.toolNames.has(name)));
    for (const requirement of missingToolGroups) blockers.push({
      code: requirement.key,
      message: `${requirement.description}（可用任一：${requirement.anyOf.join(' / ')}）`,
      setupPath: '/settings/mcp-client',
    });

    const selectedConnections = selection.connectionId
      ? context.enabledConnections.filter((connection) => connection.id === selection.connectionId)
      : context.enabledConnections;
    if (!selectedConnections.length) blockers.push({
      code: selection.connectionId ? 'selected-model-connection' : 'model-connection',
      message: selection.connectionId ? '所选模型连接不存在或已停用' : '需要先配置并启用模型连接',
      setupPath: '/connections',
    });

    if (selectedConnections.length) {
      if (selectedConnections.every((connection) => connection.health === 'error')) blockers.push({
        code: 'model-connection-health', message: '模型连接最近一次生成测试失败，请修复并重新测试', setupPath: '/connections',
      });
      else if (!selectedConnections.some((connection) => connection.health === 'ok')) warnings.push({
        code: 'model-generation-unverified', message: '模型连接尚未通过真实生成测试', setupPath: '/connections',
      });

      const usableConnections = selectedConnections.some((connection) => connection.health !== 'error')
        ? selectedConnections.filter((connection) => connection.health !== 'error')
        : selectedConnections;
      const modelCapabilities = usableConnections.map((connection) => {
        const records = connection.modelCapabilities ?? [];
        if (selection.modelId) return records.find((record) => record.modelId === selection.modelId) ?? null;
        if (connection.defaultModel) return records.find((record) => record.modelId === connection.defaultModel) ?? null;
        return records[0] ?? null;
      });
      this.assessModelRequirement('toolCalling', '模型工具调用', skill.modelRequirements.toolCalling, modelCapabilities, blockers, warnings);
      this.assessModelRequirement('vision', '模型图像输入', skill.modelRequirements.vision, modelCapabilities, blockers, warnings);
    }

    if (skill.runMode === 'agent-chat') warnings.push({
      code: 'agent-chat-required', message: '此技能需要文件、连接数据或交互审批，请在 Agent 对话中执行', setupPath: `/chat?skill=${encodeURIComponent(skill.key)}`,
    });
    if ((skill.requirements ?? []).includes('media-provider-for-rendering')) warnings.push({
      code: 'media-provider-for-rendering', message: '渲染依赖独立媒体服务；目录只能确认工具已注册，不能验证服务凭据', setupPath: '/settings/integrations',
    });

    const missingTools = missingToolGroups.flatMap((requirement) => requirement.anyOf.filter((name) => !context.toolNames.has(name)));
    const missingDependencies = [...new Set(blockers.map((blocker) => blocker.code))];
    const dependencyStatus = this.dependencyStatus(skill, context.toolNames, selectedConnections, missingToolGroups);
    const executable = skill.status === 'active' && blockers.length === 0;
    return {
      ...toPublicSkill(skill),
      missingTools,
      missingToolGroups: missingToolGroups.map((requirement) => ({ ...requirement, anyOf: [...requirement.anyOf] })),
      missingDependencies,
      dependencyStatus,
      readiness: { status: !executable ? 'blocked' : warnings.length ? 'attention' : 'ready', blockers, warnings },
      executable,
      directRunAvailable: executable && skill.runMode === 'direct',
    };
  }

  private assessModelRequirement(
    key: 'toolCalling' | 'vision',
    label: string,
    required: boolean,
    capabilities: Array<(ModelCapabilities & { modelId: string }) | null>,
    blockers: ReadinessIssue[],
    warnings: ReadinessIssue[],
  ) {
    if (!required) return;
    const usableCapabilities = key === 'toolCalling'
      ? capabilities.filter((capability) => capability?.toolProbeStatus !== 'failed')
      : capabilities;
    if (key === 'toolCalling' && capabilities.length && !usableCapabilities.length) {
      blockers.push({ code: 'model-toolCalling-probe', message: '所选模型的工具往返测试失败，请重新测试或切换模型', setupPath: '/connections' });
      return;
    }
    if (usableCapabilities.length && usableCapabilities.every((capability) => capability?.[key] === false)) {
      blockers.push({ code: `model-${key}`, message: `所选模型明确不支持${label}`, setupPath: '/connections' });
      return;
    }
    if (key === 'toolCalling' && usableCapabilities.some((capability) => capability?.toolCallingVerified)) return;
    if (usableCapabilities.some((capability) => capability?.[key] === true)) {
      warnings.push({
        code: `model-${key}-unverified`,
        message: key === 'toolCalling' ? '模型声明支持工具调用，但尚未通过完整工具往返测试' : '模型声明支持图像输入，运行前请确认连接的图像消息格式',
        setupPath: '/connections',
      });
      return;
    }
    warnings.push({ code: `model-${key}-unknown`, message: `模型的${label}能力未知，首次执行前建议测试`, setupPath: '/connections' });
  }

  private dependencyStatus(
    skill: SkillDef,
    toolNames: Set<string>,
    connections: PublicConnection[],
    missingGroups: SkillDef['toolRequirements'],
  ): Array<{ name: string; status: DependencyStatus }> {
    const groupStatus = new Map((skill.toolRequirements ?? []).map((requirement) => [requirement.key, requirement.anyOf.some((name) => toolNames.has(name)) ? 'configured' as const : 'missing' as const]));
    const missing = new Set((missingGroups ?? []).map((requirement) => requirement.key));
    const status = (name: string): DependencyStatus => {
      if (name === 'model-connection') return !connections.length ? 'missing' : connections.some((connection) => connection.health === 'ok') ? 'verified' : 'not-verified';
      if (groupStatus.has(name)) return groupStatus.get(name)!;
      if (name === 'web-search-or-browser') return (skill.toolRequirements ?? []).some((requirement) => requirement.key === 'research-source' && !missing.has(requirement.key)) ? 'configured' : 'missing';
      if (name === 'uploaded-data' || name === 'uploaded-data-or-bound-review-source') return 'requires-input';
      if (name === 'media-provider-for-rendering') return 'not-verified';
      return 'not-verified';
    };
    return [...new Set([...(skill.requirements ?? []), ...(skill.toolRequirements ?? []).map((requirement) => requirement.key)])].map((name) => ({ name, status: status(name) }));
  }
}
