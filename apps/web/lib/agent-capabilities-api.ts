import { request } from './api';

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  icon: string;
  modelRequirements: { toolCalling: boolean; vision: boolean };
  toolNames: string[];
  supportsExternalTools: boolean;
  maxSteps: number;
  availableToolNames: string[];
  source: 'builtin';
  license: string;
  readiness: 'ready' | 'attention' | 'blocked';
  missingDependencies: string[];
}

export type ReadinessStatus = 'ready' | 'attention' | 'blocked';
export type DependencyStatus = 'missing' | 'configured' | 'verified' | 'not-verified' | 'requires-input' | 'unsupported';
export interface ReadinessIssue { code: string; message: string; setupPath?: string }
export interface SkillInputProperty {
  type: 'string' | 'number' | 'boolean';
  title: string;
  description?: string;
  format?: 'single-line' | 'textarea' | 'select';
  enum?: string[];
  enumLabels?: Record<string, string>;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  default?: string | number | boolean;
}
export interface SkillInputSchema {
  type: 'object';
  additionalProperties: false;
  properties: Record<string, SkillInputProperty>;
  required: string[];
}
export interface SkillToolRequirement { key: string; description: string; anyOf: string[] }

export interface AgentSkill {
  key: string;
  name: string;
  description: string;
  category: string;
  categoryKey: string;
  icon: string;
  status: 'active' | 'reserved';
  inputHint: string;
  inputSchema: SkillInputSchema;
  examples: string[];
  hasTools: boolean;
  tools: string[];
  toolRequirements: SkillToolRequirement[];
  modelRequirements: { toolCalling: boolean; vision: boolean };
  runMode: 'direct' | 'agent-chat';
  defaultProfileId: string;
  instructions: string;
  source: 'builtin';
  sourceUrl: string;
  referenceUrls: string[];
  license: string;
  version: string;
  compatibility: string;
  requirements: string[];
  allowExternalTools: boolean;
  missingTools: string[];
  missingToolGroups: SkillToolRequirement[];
  missingDependencies: string[];
  dependencyStatus: Array<{ name: string; status: DependencyStatus }>;
  readiness: { status: ReadinessStatus; blockers: ReadinessIssue[]; warnings: ReadinessIssue[] };
  executable: boolean;
  directRunAvailable: boolean;
}

export interface AgentCapabilities {
  profiles: AgentProfile[];
  skills: AgentSkill[];
  tools: { name: string; description: string; requiresApproval: boolean; source: 'builtin' | 'external' }[];
}

export const capabilitiesApi = {
  get: (signal?: AbortSignal) => request<AgentCapabilities>('/agent/capabilities', { signal }),
  getSkill: (key: string, selection: { connectionId?: string; modelId?: string } = {}, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (selection.connectionId) query.set('connectionId', selection.connectionId);
    if (selection.modelId?.trim()) query.set('modelId', selection.modelId.trim());
    const suffix = query.size ? `?${query.toString()}` : '';
    return request<AgentSkill>(`/skills/${encodeURIComponent(key)}${suffix}`, { signal });
  },
  runSkill: (
    key: string,
    inputs: Record<string, string | number | boolean>,
    options: { connectionId: string; modelId?: string; profileId?: string },
    signal?: AbortSignal,
  ) => request<SkillRunResult>(`/skills/${encodeURIComponent(key)}/run`, {
    method: 'POST', body: JSON.stringify({ inputs, ...options }), signal,
  }),
};

export interface AgentCapabilitySelection { profileId: string; skillKeys: string[] }

export interface SkillRunResult {
  ran: boolean;
  reserved?: boolean;
  message?: string;
  errorCode?: 'reserved' | 'agent_chat_required' | 'skill_not_ready' | 'incompatible_profile' | 'execution_limit' | 'execution_failed' | 'tool_failed';
  missingDependencies?: string[];
  output?: string;
  model?: string;
  conversationId?: string;
  toolCalls?: number;
  durationMs?: number;
  usageCostKnown?: false;
  warnings?: string[];
}
