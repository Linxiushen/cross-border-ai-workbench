import { request } from '@/lib/api';

export type GatewayProtocol = 'openai_chat_completions' | 'anthropic_messages' | 'openai_responses';

export interface GatewayModelConfig {
  modelId: string;
  toolCalling?: boolean;
  vision?: boolean;
  contextWindowTokens?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  enableThinking?: boolean;
  supportsTemperature?: boolean;
  outputTokenParameter?: 'max_tokens' | 'max_completion_tokens';
}

export interface GatewayModelCapabilities extends Omit<GatewayModelConfig, 'modelId' | 'toolCalling' | 'vision'> {
  toolCalling: boolean | null;
  vision: boolean | null;
  toolCallingVerified: boolean;
  toolProbeStatus: 'untested' | 'passed' | 'failed';
}

export interface ModelProviderPreset {
  id: string;
  name: string;
  source: string;
  protocol: GatewayProtocol;
  baseUrl: string;
  description: string;
  docsUrl: string;
  auth: 'api-key' | 'deployment-specific';
  local: boolean;
}

export interface GatewayConnection {
  id: string;
  name: string;
  source: string;
  protocol: GatewayProtocol;
  baseUrl: string;
  defaultModel: string | null;
  enabled: boolean;
  models: string[];
  modelCapabilities?: Array<GatewayModelCapabilities & { modelId: string }>;
  health: 'untested' | 'ok' | 'error';
  lastTestedAt: string | null;
  lastError: string | null;
  keyHint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayConnectionInput {
  name: string;
  source: string;
  protocol: GatewayProtocol;
  baseUrl: string;
  apiKey?: string;
  defaultModel?: string | null;
  enabled?: boolean;
  modelConfigs?: GatewayModelConfig[];
}

export interface GatewayModel {
  connectionId: string;
  connectionName: string;
  protocol: GatewayProtocol;
  modelId: string;
  capabilities?: GatewayModelCapabilities;
}

export interface GatewayProbeResult {
  connection: GatewayConnection;
  models?: string[];
  latencyMs: number;
  message: string;
  toolCalling?: boolean;
}

export interface WorkstationApp {
  id: string;
  name: string;
  repoUrl: string;
  upstreamUrl?: string;
  license: string;
  category: 'gateway' | 'canvas' | 'desktop' | 'orchestration' | 'tools';
  description: string;
  integrationMode: 'api' | 'desktop-companion' | 'frontend-framework' | 'browser-tools' | 'licensed-external';
  capabilities: string[];
  notes: string[];
  defaultPort?: number;
  protocols: string[];
  sourceRevision: string;
  sourceStatus: 'verified-source';
  runtimeStatus: 'not-configured' | 'external-client';
}

export interface WorkstationAppCatalog {
  reviewedAt: string;
  apps: WorkstationApp[];
}

const CONNECTIONS = '/model-gateway/connections';

export const gatewayApi = {
  providers: (signal?: AbortSignal) => request<{ providers: ModelProviderPreset[] }>('/model-gateway/providers', { signal }),
  listConnections: (signal?: AbortSignal) => request<GatewayConnection[]>(CONNECTIONS, { signal }),
  createConnection: (body: GatewayConnectionInput) =>
    request<GatewayConnection>(CONNECTIONS, { method: 'POST', body: JSON.stringify(body) }),
  updateConnection: (id: string, body: Partial<GatewayConnectionInput>) =>
    request<GatewayConnection>(`${CONNECTIONS}/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteConnection: (id: string) =>
    request<{ deleted: boolean }>(`${CONNECTIONS}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  discoverModels: (id: string) =>
    request<GatewayProbeResult>(`${CONNECTIONS}/${encodeURIComponent(id)}/discover`, { method: 'POST' }),
  testConnection: (id: string, modelId?: string, toolCalling = false) =>
    request<GatewayProbeResult>(`${CONNECTIONS}/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({ ...(modelId ? { modelId } : {}), ...(toolCalling ? { toolCalling: true } : {}) }),
    }),
  listModels: (signal?: AbortSignal) => request<GatewayModel[]>('/model-gateway/models', { signal }),
  appCatalog: (signal?: AbortSignal) => request<WorkstationAppCatalog>('/workstation-apps/catalog', { signal }),
};
