import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { GatewayLlmTransport } from '../../agent/runtime/gateway-llm.transport';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../../model-gateway/gateway-secrets.service';
import { gatewayFixtureFrames } from '../../model-gateway/gateway-sse.fixture';
import { ModelGatewayService } from '../../model-gateway/model-gateway.service';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { TransformAction } from '../actions/transform.action';
import { WorkflowExecutorService } from '../executor.service';
import { AgentLoopAction } from './agent-loop.action';
import { ToolDispatcherService } from './tool-dispatcher.service';

afterEach(() => vi.unstubAllEnvs());

it.each(['openai_chat_completions', 'openai_responses', 'anthropic_messages'] as const)(
  'runs a workflow, dispatches its data tool, and uses its observation over %s',
  async (protocol) => {
    const requests: any[] = [];
    const name = 'respond_with_structured_output';
    const server = createServer(async (request, response) => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      requests.push(body);
      const input = requests.length === 1
        ? { thought: 'sum local order counts', action: 'use_tool', tool: 'transform', tool_input_json: JSON.stringify({ input: [12, 19], operations: [{ op: 'sum' }] }) }
        : { thought: 'report the observed result', action: 'finish', answer: JSON.stringify(body).includes('31') ? '31 orders' : 'missing tool result' };
      const id = 'call-' + requests.length;
      const payload = protocol === 'anthropic_messages'
        ? { content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' }
        : protocol === 'openai_responses'
          ? { status: 'completed', output: [{ type: 'function_call', call_id: id, id, name, arguments: JSON.stringify(input) }] }
          : { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(input) } }] } }] };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(gatewayFixtureFrames(payload));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
      const connection = {
        id: 'workflow-model', tenantId: 'tenant', name: 'test provider', source: 'custom', protocol,
        baseUrl: origin + '/v1', encryptedApiKey: null, defaultModel: 'default', enabled: true,
        models: [{ id: 'node-model', capabilities: { toolCalling: true } }],
      };
      const prisma = {
        tenantModelConnection: { findFirst: vi.fn(async ({ where }) => where.id === connection.id && where.tenantId === connection.tenantId ? connection : null) },
        workflowRun: { create: vi.fn().mockResolvedValue({ id: 'run' }), update: vi.fn().mockResolvedValue({}), findUnique: vi.fn().mockResolvedValue({ workflowId: 'workflow' }) },
        workflowStepRun: { create: vi.fn().mockResolvedValue({ id: 'step' }), update: vi.fn().mockResolvedValue({}) },
        workflow: { update: vi.fn().mockResolvedValue({}) },
      };
      const http = new GatewayHttpService();
      const transport = new GatewayLlmTransport(http);
      const gateway = new ModelGatewayService(prisma as any, new GatewaySecretsService(), http, transport);
      const accounting = { record: vi.fn() };
      const structured = new StructuredOutputService(accounting as any, gateway, transport);
      const transform = new TransformAction();
      const dispatchRegistry = { list: () => [transform], get: (type: string) => type === 'transform' ? transform : undefined };
      const loop = new AgentLoopAction(structured, new ToolDispatcherService({ get: () => dispatchRegistry } as any));
      const executor = new WorkflowExecutorService(prisma as any, { get: () => loop } as any, { drainUnconsumed: async () => [] } as any, {} as any, { emit: vi.fn() } as any);
      const result = await executor.runWorkflow({
        workflowId: 'workflow', versionId: 'v1', tenantId: 'tenant', triggeredBy: 'operator', inputs: {},
        definition: {
          modelConnection: { connectionId: connection.id },
          nodes: [{ id: 'report', type: 'agent_loop', params: { goal: 'Compute the order total', tools: ['transform'], modelId: 'node-model' } }],
          edges: [],
        },
      });
      expect(result).toMatchObject({ status: 'succeeded', outputs: { report: { outputs: { answer: '31 orders', toolsUsed: ['transform'], stepCount: 2, stopReason: 'final' } } } });
      expect(requests.map(body => body.model)).toEqual(['node-model', 'node-model']);
      expect(accounting.record).toHaveBeenCalledTimes(2);
      expect(accounting.record).toHaveBeenCalledWith(expect.objectContaining({ userId: 'operator', tenantId: 'tenant', model: 'node-model' }));
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
