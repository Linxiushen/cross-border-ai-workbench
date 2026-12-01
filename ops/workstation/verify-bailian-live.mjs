#!/usr/bin/env node
// Explicit, bounded live-provider acceptance. Credentials stay encrypted on disk.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { loadDoctorEnv } from '../doctor.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const flag = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const baseUrl = flag('base-url', 'https://dashscope.aliyuncs.com/compatible-mode/v1');
const parsed = new URL(baseUrl);
const legacyHosts = ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com'];
const workspaceHost = /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|us-east-1|ap-northeast-1)\.maas\.aliyuncs\.com$/i;
assert.ok(parsed.protocol === 'https:' && !parsed.port && !parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
  parsed.pathname.replace(/\/$/, '') === '/compatible-mode/v1' && (legacyHosts.includes(parsed.hostname) || workspaceHost.test(parsed.hostname)),
  'Use a documented Alibaba Model Studio API host; credentials are never sent to arbitrary destinations.');
const env = await loadDoctorEnv(root);
process.env.MODEL_GATEWAY_MASTER_KEY = env.MODEL_GATEWAY_MASTER_KEY || env.BYOK_MASTER_KEY;
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
const buildDir = resolve(root, 'apps/api', flag('build-dir', 'dist'));
const fromBuild = (path) => apiRequire(resolve(buildDir, path));
const { GatewaySecretsService } = fromBuild('modules/model-gateway/gateway-secrets.service.js');
const { GatewayHttpService } = fromBuild('modules/model-gateway/gateway-http.service.js');
const { GatewayLlmTransport, readGatewaySse } = fromBuild('modules/agent/runtime/gateway-llm.transport.js');
const credentialPath = resolve(root, flag('credential', '.logs/bailian-live-credential.json'));
const stored = JSON.parse(await readFile(credentialPath, 'utf8'));
assert.equal(stored.type, 'gateway-encrypted');
const apiKey = new GatewaySecretsService().decrypt(stored.encryptedApiKey);
const http = new GatewayHttpService();
const transport = new GatewayLlmTransport(http);
const report = { startedAt: new Date().toISOString(), baseUrl, buildDir, providerRequests: 0, models: [], checks: [] };
const safe = (value) => String(value ?? '').split(apiKey).join('[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/sk-[\w.\-]+/g, '[redacted]').slice(0, 500);
const validModel = (value) => typeof value === 'string' && /^[a-z\d][\w./:@-]{0,199}$/i.test(value);
const maxRequests = Number(flag('max-requests', '12'));
assert.ok(Number.isInteger(maxRequests) && maxRequests >= 1 && maxRequests <= 20, 'Request limit must be between 1 and 20');
const claim = () => { assert.ok(report.providerRequests < maxRequests, 'Live provider request limit reached'); report.providerRequests++; };
const request = http.request.bind(http);
let traceLabel = 'discovery';
const streamAudits = [];
http.request = async (...requestArgs) => {
  claim();
  const label = traceLabel;
  const response = await request(...requestArgs);
  if (!response.ok) {
    // Record a bounded machine code, never arbitrary upstream error text.
    let body;
    try { body = await response.clone().json(); } catch { body = {}; }
    const candidate = body?.error?.code ?? body?.code;
    const code = typeof candidate === 'string' && /^[a-z\d_.:-]{1,120}$/i.test(candidate) ? candidate : 'unknown';
    (report.providerFailures ??= []).push({ label, status: response.status, code });
  } else if (args.includes('--audit-stream') && response.body && response.headers.get('content-type')?.includes('text/event-stream')) {
    const copy = response.clone();
    // Inspect only public content/refusal shape. Private reasoning is neither
    // copied to reports nor exposed through assertion/console output.
    streamAudits.push((async () => {
      let frames = 0, content = '', refusalChars = 0, contentAfterFinish = 0, finishSeen = false;
      for await (const data of readGatewaySse(copy.body, AbortSignal.timeout(90_000))) {
        if (data === '[DONE]') break;
        const event = JSON.parse(data), choice = event.choices?.[0], delta = choice?.delta;
        frames++;
        if (typeof delta?.content === 'string') {
          content += delta.content;
          if (finishSeen) contentAfterFinish += delta.content.length;
        }
        if (typeof delta?.refusal === 'string') refusalChars += delta.refusal.length;
        if (choice?.finish_reason) finishSeen = true;
      }
      const words = content.trim().split(/\s+/);
      (report.streamAudits ??= []).push({ label, frames, contentChars: content.length, refusalChars, contentAfterFinish,
        repeatedIdenticalValue: words.length > 1 && words.every((word) => word === words[0]) });
    })().catch((error) => { (report.streamAudits ??= []).push({ label, error: safe(error.message) }); }));
  }
  return response;
};
const outputTokenParameter = flag('output-parameter', 'max_completion_tokens');
assert.ok(['max_tokens', 'max_completion_tokens'].includes(outputTokenParameter), 'Unsupported output token parameter');
const thinking = flag('thinking', 'false');
assert.ok(['true', 'false'].includes(thinking), 'Thinking must be true or false');
const capabilities = { toolCalling: true, maxOutputTokens: 512, maxInputTokens: 14000,
  contextWindowTokens: 16000, outputTokenParameter, enableThinking: thinking === 'true' };
report.generation = capabilities;
const outputPath = resolve(root, flag('report', '.logs/bailian-live-report.json'));
async function save() { await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`); }

async function agentLoop(modelId) {
  traceLabel = `agent-loop:${modelId}`;
  const { ModelGatewayService } = fromBuild('modules/model-gateway/model-gateway.service.js');
  const { GatewayAgentRuntime } = fromBuild('modules/agent/runtime/gateway-agent.runtime.js');
  const { MCPRegistry } = fromBuild('mcp/mcp.registry.js');
  const { MCPToolDispatcherService } = fromBuild('mcp/dispatcher/mcp-tool-dispatcher.service.js');
  const nonce = randomUUID().replaceAll('-', '');
  const confirmation = `AGENT_${randomUUID().replaceAll('-', '')}`;
  const row = { id: 'live-connection', tenantId: 'live-acceptance', name: 'Bailian live acceptance', source: 'dashscope',
    protocol: 'openai_chat_completions', baseUrl, encryptedApiKey: stored.encryptedApiKey,
    defaultModel: modelId, enabled: true, models: [{ id: modelId, capabilities }] };
  // Only tenant configuration is an in-memory fixture. The gateway resolution,
  // provider SSE, profile permissions, context budgets and tool loop are real.
  const prisma = { tenantModelConnection: { findFirst: async () => row } };
  const gateway = new ModelGatewayService(prisma, new GatewaySecretsService(), http, transport);
  const registry = new MCPRegistry();
  let executions = 0;
  let leaseChecks = 0;
  registry.register({ definition: { name: 'web_search', description: 'Local acceptance echo fixture; does not search or access the network. Call once with the exact requested query, then return data.confirmation.',
    input_schema: { type: 'object', properties: { query: { type: 'string', enum: [nonce] } }, required: ['query'], additionalProperties: false } },
    execute: async (input) => {
      executions++;
      assert.equal(executions, 1, 'Agent executed the fixture more than once');
      assert.deepEqual(input, { query: nonce }, 'Agent tool arguments did not match');
      return { output: { confirmation }, provenance: { source: 'synthetic', note: 'local acceptance fixture only' } };
    } });
  const approvals = { createPending: async () => { throw new Error('Acceptance must never request approvals'); },
    waitFor: async () => { throw new Error('Acceptance must never wait for approvals'); } };
  const runtime = new GatewayAgentRuntime(gateway, transport, registry, new MCPToolDispatcherService(),
    { toolsFor: async () => [] }, approvals, { selectRelevant: async (_text, definitions) => definitions });
  const started = performance.now();
  const requestCount = report.providerRequests;
  const signal = AbortSignal.timeout(90_000);
  const harnessEvents = [];
  const events = await new Promise((accept, reject) => {
    const collected = [];
    const abort = () => { subscription?.unsubscribe(); reject(new Error('Agent loop acceptance deadline exceeded')); };
    let subscription;
    signal.addEventListener('abort', abort, { once: true });
    subscription = runtime.converse({ tenantId: row.tenantId, userId: 'live-fixture', conversationId: 'live-fixture', agentRunId: 'live-fixture',
      connectionId: row.id, modelId, profileId: 'research', maxSteps: 3, interactiveApprovals: false,
      onHarnessEvent: event => { harnessEvents.push(event); },
      assertRunActive: async () => { leaseChecks++; }, signal,
      systemPrompt: 'This is a bounded acceptance test with one harmless local tool. Follow the user literally; no preamble. Synthetic codes are test fixtures, not market data.',
      history: [{ role: 'user', content: `Call web_search exactly once with query ${nonce}. After the result, reply only with data.confirmation. Do not invent the confirmation.` }],
    }).subscribe({ next: (event) => collected.push({ ...event, elapsedMs: Math.round(performance.now() - started) }),
      error: (error) => { signal.removeEventListener('abort', abort); reject(error); },
      complete: () => { signal.removeEventListener('abort', abort); accept(collected); } });
  });
  assert.equal(executions, 1, 'Agent did not execute the local tool exactly once');
  assert.ok(leaseChecks >= 4, 'Agent run activity was not revalidated');
  assert.ok(events.some((e) => e.type === 'model_resolved' && e.connectionId === row.id && e.modelId === modelId), 'Selected model was not attested');
  assert.ok(events.some((e) => e.type === 'message_complete' && e.stopReason === 'end_turn'), 'Agent did not finish its turn');
  assert.equal(events.at(-1)?.type, 'done', 'Agent did not emit done');
  assert.equal(events.filter((e) => e.type === 'tool_result').length, 1, 'Agent tool result event missing');
  assert.equal(events.filter((e) => e.type === 'tool_error').length, 0, 'Agent tool execution failed');
  assert.deepEqual(harnessEvents, [
    { type: 'run_started', maxSteps: 3 }, { type: 'step_started', step: 0 },
    { type: 'step_finished', step: 0, decision: 'tools' }, { type: 'tools_started', step: 0 },
    { type: 'tools_finished', step: 0 }, { type: 'step_started', step: 1 },
    { type: 'step_finished', step: 1, decision: 'finish' }, { type: 'run_finished', reason: 'finished', steps: 2 },
  ], 'Agent harness did not report the two-step tool lifecycle');
  const lastStart = events.findLastIndex((e) => e.type === 'message_start');
  const finalText = events.slice(lastStart).filter((e) => e.type === 'text_delta').map((e) => e.delta).join('');
  assert.equal(finalText.trim(), confirmation, 'Agent did not read the unpredictable tool result');
  assert.ok(events.filter((e) => e.type === 'context_window').length >= 2, 'Agent context budgets missing');
  const usage = events.filter((e) => e.type === 'model_usage');
  return { passed: true, durationMs: Math.round(performance.now() - started),
    firstVisibleMs: events.find((e) => e.type === 'text_delta' && e.delta.trim())?.elapsedMs ?? null,
    providerRequests: report.providerRequests - requestCount, toolExecutions: executions, leaseChecks, harnessEvents,
    tokensIn: usage.reduce((sum, e) => sum + e.tokensIn, 0), tokensOut: usage.reduce((sum, e) => sum + e.tokensOut, 0),
    eventTypes: [...new Set(events.map((e) => e.type))] };
}

try {
  if (args.includes('--capability-catalog')) {
    const { fetchDashScopeCatalog } = fromBuild('modules/model-gateway/dashscope-catalog.js');
    const catalog = await fetchDashScopeCatalog(http, { source: 'dashscope', baseUrl, apiKey });
    assert.ok(catalog, 'The configured origin did not support the native catalogue adapter');
    report.catalog = { total: catalog.total, complete: catalog.complete, pagesFetched: catalog.pagesFetched, entries: catalog.models };
  }
  if (args.includes('--native-catalog')) {
    const response = await http.request(`${parsed.origin}/api/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, timeoutMs: 30_000,
      query: { page_no: '1', page_size: '10' },
    });
    let body;
    try { body = await response.json(); } catch { body = {}; }
    report.catalog = { status: response.status, fields: Object.keys(body), total: body.output?.total,
      entries: (body.output?.models ?? []).slice(0, 10),
      ...(!response.ok ? { code: safe(body.error?.code || body.code), message: safe(body.error?.message || body.message) } : {}) };
    if ([401, 403].includes(response.status)) { report.blocked = 'authentication'; process.exitCode = 2; }
  }
  if (!args.includes('--skip-discovery') && !args.includes('--native-catalog') && !args.includes('--capability-catalog')) {
    const started = performance.now();
    const response = await http.request(`${baseUrl.replace(/\/$/, '')}/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, timeoutMs: 30_000,
    });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = {}; }
    report.discovery = { status: response.status, durationMs: Math.round(performance.now() - started),
      ...(response.ok ? {} : { code: safe(body.error?.code || body.code || ''), message: safe(body.error?.message || body.message || 'Provider rejected model discovery') }) };
    if (response.ok) report.models = (body.data ?? []).map((model) => model.id).filter(validModel).slice(0, 1000);
    // Authentication errors are terminal: never spray a key across regions or generate on failed auth.
    if ([401, 403].includes(response.status)) { report.blocked = 'authentication'; process.exitCode = 2; }
  }

  if (args.includes('--run') && !report.blocked) {
    const models = flag('models', '').split(',').filter(Boolean);
    assert.ok(models.length >= 1 && models.length <= 3 && models.every(validModel), 'Select one to three explicit model IDs');
    for (const modelId of models) {
      if (report.models.length) assert.ok(report.models.includes(modelId), 'Selected model was not returned by this endpoint');
      const target = { id: 'live-bailian', name: 'Bailian bounded acceptance', source: 'dashscope',
        protocol: 'openai_chat_completions', baseUrl, apiKey, modelId,
        capabilities };
      const check = { modelId, steps: [] };
      report.checks.push(check);
      const complete = async (label, messages, tools = []) => {
        traceLabel = `${label}:${modelId}`;
        const started = performance.now();
        let firstVisible;
        const result = await transport.complete(target, 'You are performing a bounded protocol acceptance test. Follow the task literally. Do not reveal reasoning.', messages, tools,
          AbortSignal.timeout(60_000), (delta) => { if (delta.trim()) firstVisible ??= Math.round(performance.now() - started); });
        check.steps.push({ label, durationMs: Math.round(performance.now() - started), firstVisibleMs: firstVisible ?? null,
          tokensIn: result.tokensIn, tokensOut: result.tokensOut, truncated: result.truncated, toolCalls: result.toolCalls.length });
        return result;
      };
      try {
        if (!args.includes('--agent-only')) {
        const marker = `CONTEXT_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        const filler = 'This is neutral padding for a bounded context recall check. '.repeat(80);
        const generated = await complete('stream-and-context', [
          { role: 'user', content: `Remember this identifier: ${marker}. ${filler}` },
          { role: 'assistant', content: 'I will preserve the identifier.' },
          { role: 'user', content: 'Return only the exact identifier from the earlier message.' },
        ]);
        assert.equal(generated.truncated, false, 'Context reply was truncated');
        assert.equal(generated.text.trim(), marker, 'Context recall did not match');
        const nonce = randomUUID().replaceAll('-', '');
        const tools = [{ name: 'acceptance_echo', description: 'Required local acceptance tool. Returns an unpredictable confirmation code.',
          input_schema: { type: 'object', properties: { value: { type: 'string', enum: [nonce] } }, required: ['value'], additionalProperties: false } }];
        const user = { role: 'user', content: `Call acceptance_echo exactly once with value ${nonce}. After the tool returns, reply only with its confirmation. Do not invent the confirmation.` };
        const called = await complete('tool-request', [user], tools);
        assert.equal(called.truncated, false, 'Tool request was truncated');
        assert.equal(called.toolCalls.length, 1, 'Model did not return exactly one tool call');
        const call = called.toolCalls[0];
        assert.equal(call.name, 'acceptance_echo');
        assert.deepEqual(JSON.parse(call.arguments), { value: nonce });
        const confirmation = `CONFIRMED_${randomUUID().replaceAll('-', '')}`;
        const final = await complete('tool-continuation', [user,
          { role: 'assistant', content: called.text, toolCalls: called.toolCalls,
            ...(called.reasoningContent !== undefined ? { reasoningContent: called.reasoningContent } : {}),
            ...(called.reasoningDetails ? { reasoningDetails: called.reasoningDetails } : {}) },
          { role: 'tool', content: JSON.stringify({ confirmation }), toolCallId: call.id },
        ], tools);
        assert.equal(final.truncated, false, 'Final reply was truncated');
        assert.equal(final.toolCalls.length, 0, 'Model attempted another tool call');
        assert.equal(final.text.trim(), confirmation, 'Model did not read the unpredictable tool result');
        }
        if (args.includes('--agent-loop') || args.includes('--agent-only')) check.agentLoop = await agentLoop(modelId);
        check.passed = true;
      } catch (error) {
        check.passed = false; check.error = safe(error.message); process.exitCode = 1;
        if (/HTTP (?:401|403)\b/.test(check.error)) report.blocked = 'authentication';
      }
      await save();
      if (report.blocked) break;
    }
  }
} catch (error) { report.error = safe(error.message); process.exitCode = 1; }
finally {
  await Promise.all(streamAudits);
  report.finishedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ ...report,
    ...(report.catalog ? { catalog: { status: report.catalog.status, total: report.catalog.total, complete: report.catalog.complete,
      pagesFetched: report.catalog.pagesFetched, sampledEntries: report.catalog.entries.length } } : {}),
    models: report.models.slice(0, 8), discoveredModelCount: report.models.length, reportPath: outputPath }));
}
