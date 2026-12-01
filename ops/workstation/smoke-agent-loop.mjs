/** End-to-end Agent acceptance against a running LOCAL workbench.
 * Set WORKSTATION_SMOKE_EMAIL / WORKSTATION_SMOKE_PASSWORD and optionally
 * WORKSTATION_SMOKE_API (default http://localhost:3001/api/v1/).
 * The API must already allow exactly http://127.0.0.1:3438 through
 * MODEL_GATEWAY_ALLOWED_ORIGINS. This script never changes environment/services.
 *
 * The model is an explicitly deterministic local HTTP fixture, NOT real inference.
 * Only approve performs a real public, read-only DeepWiki tools/call, using the
 * generic repository modelcontextprotocol/typescript-sdk. No private task data
 * or login credentials are sent to the public MCP service.
 *
 * Creates and finally deletes its own temporary model connection/conversations.
 * Approval/trace audit rows follow the application's normal retention policy.
 * No dependencies or API build imports: node ops/workstation/smoke-agent-loop.mjs
 * Add --ui to leave the fixture available for tagged browser acceptance tasks.
 * In UI mode, type finish on stdin (or press Ctrl+C) to remove its resources.
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

async function main() {
const apiUrl = new URL(process.env.WORKSTATION_SMOKE_API || 'http://localhost:3001/api/v1/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname) || !/^https?:$/.test(apiUrl.protocol) || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) throw new Error('Only a loopback workbench API without embedded credentials is accepted');
if (!apiUrl.pathname.endsWith('/')) apiUrl.pathname += '/';
if (!process.env.WORKSTATION_SMOKE_EMAIL || !process.env.WORKSTATION_SMOKE_PASSWORD) throw new Error('Set WORKSTATION_SMOKE_EMAIL and WORKSTATION_SMOKE_PASSWORD');

const fixtureOrigin = 'http://127.0.0.1:3438';
const runId = randomUUID();
const runTag = runId.replaceAll('-', '').slice(0, 12).replace(/\d/g, (digit) => String.fromCharCode(97 + Number(digit)));
const modelId = `workstation-smoke-fixture-${runTag}`;
const connectionName = `Agent loop fixture ${runTag}`;
const uiMode = process.argv.includes('--ui');
const uiPrefix = `UI-SMOKE-${runTag}`;
const repoName = 'modelcontextprotocol/typescript-sdk';
const connectionIds = new Set();
const conversationIds = new Set();
const approvalIds = new Set();
const scenarioTexts = new Map();
const uiScenarios = new Map();
const checks = [];
const cleanup = [];
let token;
let active;
let expectedTool;
let selectedMcp;
let server;
let stage = 'fixture-start';
let fatal;
let uiStopReason;
let fixtureFailures = 0;

function assert(condition, message) { if (!condition) throw new Error(message); }
function uuid(value) { return typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value); }
function isOwnUiText(value) {
  return typeof value === 'string' && value.startsWith(uiPrefix) && (value.length === uiPrefix.length || /^[\s:：-]/.test(value.slice(uiPrefix.length)));
}
function scenarioForRequest(body) {
  if (!uiMode) return active;
  assert(Array.isArray(body.messages), 'Fixture messages are required');
  const userMessages = body.messages.filter((message) => message.role === 'user');
  assert(userMessages.length > 0 && userMessages.every((message) => isOwnUiText(message.content)), 'UI fixture only accepts this run exact task marker');
  const text = userMessages.at(-1).content;
  assert(text.length <= 32_768, 'UI fixture task marker is too large');
  let scenario = uiScenarios.get(text);
  if (!scenario) {
    assert(uiScenarios.size < 12, 'UI fixture task limit reached');
    scenario = { name: `ui-${uiScenarios.size + 1}`, text, modelRequests: 0, fixtureFailures: 0, remoteResultCharacters: 0 };
    uiScenarios.set(text, scenario);
  }
  return scenario;
}
function verifyIssuedTool(body, scenario) {
  const assistant = body.messages.findLast((message) => message.role === 'assistant' && message.tool_calls?.some((tool) => tool.id === scenario.toolUseId));
  assert(assistant?.tool_calls?.length === 1, 'Fixture result has no unique issued tool call');
  const issued = assistant.tool_calls[0];
  const input = JSON.parse(issued.function?.arguments);
  assert(issued.id === scenario.toolUseId && issued.type === 'function' && issued.function?.name === expectedTool && input.repoName === repoName && Object.keys(input).length === 1, 'Fixture received an unexpected tool call');
}
async function request(path, options = {}, accepted = [200, 201]) {
  const response = await fetch(new URL(path, apiUrl), {
    ...options, signal: options.signal ?? AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  if (!accepted.includes(response.status)) { await response.body?.cancel(); throw new Error(`${path.split('?')[0]} returned HTTP ${response.status}`); }
  let value;
  try { value = await response.json(); } catch { throw new Error(`${path.split('?')[0]} returned invalid JSON`); }
  return { status: response.status, value };
}
async function call(path, options) { return (await request(path, options)).value; }

function sendFixture(res, scenario, delta, finish = null, usage) {
  res.write(`data: ${JSON.stringify({ id: `fixture-${runTag}-${scenario.name}`, object: 'chat.completion.chunk', model: modelId,
    choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`);
}
async function startFixture() {
  server = createServer(async (req, res) => {
    let scenario;
    try {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: modelId, object: 'model', owned_by: 'deterministic-smoke-fixture' }] })); return;
      }
      assert(req.method === 'POST' && req.url === '/v1/chat/completions', 'Unexpected fixture route');
      const chunks = []; let bytes = 0;
      for await (const chunk of req) { bytes += chunk.length; assert(bytes <= 2 * 1024 * 1024, 'Fixture input exceeded 2 MiB'); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      scenario = scenarioForRequest(body);
      assert(scenario && body.model === modelId && body.stream === true, 'No active smoke scenario or incorrect fixture model');
      assert(Array.isArray(body.messages) && body.messages.some((message) => message.role === 'user' && message.content === scenario.text), 'Fixture received unrelated conversation content');
      assert(body.tools?.some((tool) => tool.function?.name === expectedTool), 'Reviewed DeepWiki tool is absent from this Agent profile');
      const result = body.messages.at(-1);
      scenario.modelRequests++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      sendFixture(res, scenario, { role: 'assistant' });
      if (result?.role !== 'tool') {
        assert(scenario.modelRequests === 1, 'Unexpected repeated initial fixture request');
        scenario.toolUseId = `call_${randomUUID().replaceAll('-', '')}`;
        sendFixture(res, scenario, { tool_calls: [{ index: 0, id: scenario.toolUseId, type: 'function', function: { name: expectedTool, arguments: JSON.stringify({ repoName }) } }] });
        sendFixture(res, scenario, {}, 'tool_calls', { prompt_tokens: 12, completion_tokens: 8 });
      } else {
        assert(scenario.name !== 'cancel' && scenario.modelRequests === 2 && result.tool_call_id === scenario.toolUseId, 'Cancelled/repeated tool unexpectedly reached the model fixture');
        verifyIssuedTool(body, scenario);
        const envelope = JSON.parse(result.content);
        const approved = uiMode ? envelope.data?.ok === true : scenario.name === 'approve';
        if (approved) {
          assert(envelope.data?.ok === true && typeof envelope.data.text === 'string' && envelope.data.text.trim() && envelope.provenance?.source === 'real', 'Real MCP did not provide a successful nonempty result');
          scenario.remoteResultCharacters = envelope.data.text.length;
        } else assert(typeof envelope.error === 'string' && /拒绝/.test(envelope.error), 'Rejected approval did not return a controlled tool error');
        scenario.sawToolMessage = true;
        scenario.outcome = approved ? 'approved-real-public-mcp' : 'rejected-no-remote-call';
        scenario.finalMarker = `SMOKE_FIXTURE_FINAL_${runTag}_${scenario.name}`;
        const text = `${scenario.finalMarker} · deterministic fixture, not model inference. ${approved ? 'Real public MCP result received.' : 'Approval rejected; remote tool was not executed.'}`;
        const split = Math.floor(text.length / 2);
        sendFixture(res, scenario, { content: text.slice(0, split) });
        sendFixture(res, scenario, { content: text.slice(split) });
        sendFixture(res, scenario, {}, 'stop', { prompt_tokens: 16, completion_tokens: 10 });
      }
      res.end('data: [DONE]\n\n');
    } catch {
      fixtureFailures++;
      if (scenario) scenario.fixtureFailures++;
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Deterministic acceptance fixture rejected an unexpected request' } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ host: '127.0.0.1', port: 3438, exclusive: true }, resolve); });
}

async function waitForUiTasks(connectionId) {
  console.log(JSON.stringify({ type: 'ui-fixture-ready', syntheticFixture: true, realInference: false, runTag, connectionId, connectionName, modelId,
    promptPrefix: uiPrefix, examplePrompt: `${uiPrefix}-approve: 请读取公开仓库 ${repoName} 的文档目录。本次仅验收真实 MCP 审批链路，模型响应是明确标记的本地确定性 fixture。`,
    expectedPublicTool: expectedTool, fixedPublicRepository: repoName, expiresInSeconds: 600,
    instruction: 'Select this temporary connection and model in the browser. Use a new task with a unique prompt starting with promptPrefix for each approval, rejection, or cancellation. Type finish on stdin or press Ctrl+C for cleanup.' }, null, 2));
  return new Promise((resolve) => {
    const stdin = createInterface({ input: process.stdin, terminal: false });
    let stopping = false;
    const stop = (reason) => {
      if (stopping) return;
      stopping = true; clearTimeout(deadline);
      process.removeListener('SIGINT', onInterrupt); process.removeListener('SIGTERM', onTerminate);
      stdin.close(); process.stdin.pause(); resolve(reason);
    };
    const onInterrupt = () => stop('SIGINT');
    const onTerminate = () => stop('SIGTERM');
    const deadline = setTimeout(() => stop('10-minute-deadline'), 600_000);
    process.on('SIGINT', onInterrupt); process.on('SIGTERM', onTerminate);
    stdin.on('line', (line) => { if (line.trim() === 'finish') stop('stdin-finish'); });
    // A noninteractive runner may close stdin; the bounded fixture remains alive
    // until a signal or its deadline so browser verification still has time.
  });
}

async function consumeAgent(scenario, connectionId) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 120_000);
  let reader;
  let expectedCancellation = false;
  try {
    const response = await fetch(new URL('agent/converse', apiUrl), {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ text: scenario.text, connectionId, modelId, profileId: 'research' }),
    });
    assert(response.ok && response.headers.get('content-type')?.includes('text/event-stream') && response.body, `Agent converse did not provide SSE (HTTP ${response.status})`);
    reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let received = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.byteLength; assert(received < 2 * 1024 * 1024, 'Agent SSE exceeded smoke result limit');
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index); buffer = buffer.slice(boundary.index + boundary[0].length);
        const payload = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
        if (!payload) continue;
        let event;
        try { event = JSON.parse(payload); }
        catch { throw new Error('Local Agent SSE returned invalid JSON'); }
        assert(scenario.events.length < 200, 'Agent emitted too many smoke events');
        scenario.events.push(event);
        if (uuid(event.conversationId)) {
          conversationIds.add(event.conversationId);
          assert(!scenario.conversationId || scenario.conversationId === event.conversationId, 'Agent switched conversations unexpectedly');
          scenario.conversationId = event.conversationId;
        }
        if (event.type !== 'tool_approval_request') continue;
        assert(!scenario.approvalId && uuid(event.approvalId), 'Unexpected duplicate/invalid approval');
        assert(event.toolName === expectedTool && event.toolUseId === scenario.toolUseId && event.input?.repoName === repoName && Object.keys(event.input).length === 1, 'Approval input differs from the reviewed public read-only call');
        approvalIds.add(event.approvalId); scenario.approvalId = event.approvalId;
        const pending = await call(`agent/conversations/${scenario.conversationId}/approvals`);
        assert(pending.some((row) => row.id === event.approvalId && row.status === 'pending' && row.toolName === expectedTool), 'SSE approval is not durably pending');
        scenario.pendingVerified = true;
        if (scenario.name === 'cancel') { expectedCancellation = true; controller.abort(); return; }
        const decided = await call(`agent/approvals/${event.approvalId}/${scenario.name === 'approve' ? 'approve' : 'reject'}`, { method: 'POST', body: JSON.stringify({ note: `Local acceptance ${scenario.name}: generic public read-only repository structure only.` }) });
        assert(decided.status === (scenario.name === 'approve' ? 'approved' : 'rejected'), 'Approval endpoint returned an incorrect decision');
      }
    }
    assert(scenario.events.some((event) => event.type === 'done'), 'Agent stream ended before persistence-confirmed done');
  } catch (error) {
    if (!(expectedCancellation && controller.signal.aborted)) throw error;
  } finally { clearTimeout(deadline); controller.abort(); if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); } }
}

async function verifyScenario(name, connectionId) {
  const started = Date.now();
  const text = `SMOKE-${runTag}-${name}: 请读取公开仓库 ${repoName} 的文档目录。本次使用明确标记的本地确定性模型 fixture 验收审批链路。`;
  const scenario = { name, text, modelRequests: 0, fixtureFailures: 0, events: [], remoteResultCharacters: 0 };
  scenarioTexts.set(name, text); active = scenario;
  await consumeAgent(scenario, connectionId);
  assert(scenario.pendingVerified && scenario.approvalId && scenario.conversationId, 'Scenario never reached a persisted approval');
  if (name === 'cancel') {
    let pending;
    for (let attempt = 0; attempt < 30; attempt++) {
      pending = await call(`agent/conversations/${scenario.conversationId}/approvals`);
      if (!pending.some((row) => row.id === scenario.approvalId)) break;
      await delay(100);
    }
    assert(!pending.some((row) => row.id === scenario.approvalId), 'Cancelled approval remained pending');
    const late = await request(`agent/approvals/${scenario.approvalId}/approve`, { method: 'POST', body: '{}' }, [400, 409]);
    assert([400, 409].includes(late.status), 'Cancelled approval could be approved afterward');
    assert(scenario.modelRequests === 1 && !scenario.events.some((event) => event.type === 'tool_result'), 'Cancelled tool proceeded past approval');
  } else {
    assert(scenario.modelRequests === 2 && scenario.sawToolMessage && scenario.fixtureFailures === 0, 'Agent did not complete the two-request tool loop');
    assert(scenario.events.some((event) => event.type === 'model_resolved' && event.connectionId === connectionId && event.modelId === modelId), 'Agent silently used another model connection');
    if (name === 'approve') assert(scenario.remoteResultCharacters > 0 && scenario.events.some((event) => event.type === 'tool_result' && event.output?.ok === true && event.provenance?.source === 'real'), 'Approved public MCP result was absent');
    else assert(scenario.events.some((event) => event.type === 'tool_error' && /拒绝/.test(event.error)) && !scenario.events.some((event) => event.type === 'tool_result'), 'Rejected call was not reported as failure');
  }
  const messages = await call(`agent/conversations/${scenario.conversationId}/messages`);
  assert(messages.filter((message) => message.role === 'user').length === 1, 'User message was not persisted exactly once');
  const assistant = messages.filter((message) => message.role === 'assistant');
  if (name === 'cancel') assert(!assistant.some((message) => message.content?.toolResults?.some((result) => result.output?.ok === true)), 'Cancelled history contains successful tool execution');
  else {
    assert(assistant.length === 1 && assistant[0].content?.text?.includes(scenario.finalMarker), 'Fixture final answer was not persisted exactly once');
    const results = assistant[0].content?.toolResults ?? [];
    assert(results.some((result) => result.name === expectedTool && (name === 'approve' ? result.output?.ok === true : result.failed === true)), 'Persisted tool result does not match its approval decision');
  }
  checks.push({ name: `agent-loop:${name}`, ok: true, durationMs: Date.now() - started, conversationId: scenario.conversationId, approvalId: scenario.approvalId,
    modelRequests: scenario.modelRequests, pendingVerified: true, eventTypes: [...new Set(scenario.events.map((event) => event.type))], persistedMessages: messages.length,
    ...(name === 'approve' ? { remoteMcpEndpoint: selectedMcp.url, remoteTool: 'read_wiki_structure', publicRepository: repoName, remoteResultCharacters: scenario.remoteResultCharacters } : { remoteToolExecuted: false }) });
  active = undefined;
}

async function cleanupCreated() {
  if (!token) return;
  // Recover only this run's exact marker if a disconnect hid its initial SSE ID.
  try {
    const conversations = await call('agent/conversations');
    for (const row of conversations) {
      if (conversationIds.has(row.id) || !(uiMode ? isOwnUiText(row.title) : [...scenarioTexts.values()].some((text) => row.title === text.slice(0, 24)))) continue;
      const messages = await call(`agent/conversations/${row.id}/messages`);
      if (messages.some((message) => message.role === 'user' && (uiMode ? isOwnUiText(message.content?.text) : [...scenarioTexts.values()].includes(message.content?.text)))) conversationIds.add(row.id);
    }
  } catch { cleanup.push({ kind: 'conversation-id-recovery', ok: false }); }
  for (const id of conversationIds) {
    try {
      const pending = await call(`agent/conversations/${id}/approvals`);
      if (uiMode) for (const row of pending) {
        if (row.toolName === expectedTool && row.input?.repoName === repoName && Object.keys(row.input).length === 1 && uuid(row.id)) approvalIds.add(row.id);
      }
      for (const row of pending.filter((row) => approvalIds.has(row.id))) await request(`agent/approvals/${row.id}/reject`, { method: 'POST', body: '{}' }, [200, 201, 400, 409]);
      await request(`agent/conversations/${id}`, { method: 'DELETE' }, [200, 404]); cleanup.push({ kind: 'conversation', id, ok: true });
    } catch { cleanup.push({ kind: 'conversation', id, ok: false }); }
  }
  try {
    const connections = await call('model-gateway/connections');
    for (const row of connections) if (row.name === connectionName && row.source === 'workstation-smoke-fixture' && row.baseUrl === `${fixtureOrigin}/v1`) connectionIds.add(row.id);
  } catch { cleanup.push({ kind: 'connection-id-recovery', ok: false }); }
  for (const id of connectionIds) {
    try { await request(`model-gateway/connections/${id}`, { method: 'DELETE' }, [200, 404]); cleanup.push({ kind: 'model-connection', id, ok: true }); }
    catch { cleanup.push({ kind: 'model-connection', id, ok: false }); }
  }
}

try {
  await startFixture();
  stage = 'login';
  const login = await call('auth/login', { method: 'POST', body: JSON.stringify({ email: process.env.WORKSTATION_SMOKE_EMAIL, password: process.env.WORKSTATION_SMOKE_PASSWORD }) });
  assert(login.accessToken && login.user?.tenantId, 'Local login returned no tenant identity'); token = login.accessToken;
  stage = 'reviewed-mcp-prerequisite';
  const servers = await call('mcp-client/servers');
  selectedMcp = servers.find((connection) => connection.url === 'https://mcp.deepwiki.com/mcp' && connection.enabled && connection.status === 'connected' && !connection.hasAuthHeader && connection.tools?.some((tool) => tool.name === 'read_wiki_structure'));
  assert(selectedMcp, 'A connected no-key DeepWiki service with read_wiki_structure is required; provision it first');
  const capabilities = await call('agent/capabilities');
  expectedTool = capabilities.tools?.find((tool) => tool.source === 'external' && tool.name.endsWith('_read_wiki_structure') && tool.description.startsWith(`[外部 MCP: ${selectedMcp.name}]`))?.name;
  assert(expectedTool, 'DeepWiki structure tool is not present in the tenant Agent capability list');
  stage = 'temporary-model-connection';
  const connection = await call('model-gateway/connections', { method: 'POST', body: JSON.stringify({ name: connectionName, source: 'workstation-smoke-fixture', protocol: 'openai_chat_completions', baseUrl: `${fixtureOrigin}/v1`, defaultModel: modelId, enabled: true }) });
  assert(uuid(connection.id), 'Temporary model connection returned no UUID'); connectionIds.add(connection.id);
  stage = 'fixture-origin-permission';
  const discovered = await call(`model-gateway/connections/${connection.id}/discover`, { method: 'POST', body: '{}' });
  assert(discovered.models?.includes(modelId) && !discovered.connection?.lastError, 'API cannot reach the local fixture; configure the exact administrator origin and rebuild/restart API first');
  if (uiMode) { stage = 'ui-browser-acceptance'; uiStopReason = await waitForUiTasks(connection.id); }
  else for (const name of ['approve', 'reject', 'cancel']) { stage = `agent-loop:${name}`; await verifyScenario(name, connection.id); }
} catch {
  fatal = { stage, message: 'Acceptance check failed; verify the local API, fixture prerequisites and configuration. Response bodies and raw errors are omitted.' };
  checks.push({ name: stage, ok: false, error: fatal.message });
} finally {
  active = undefined;
  await cleanupCreated();
  if (server?.listening) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}
const cleanupOk = cleanup.every((item) => item.ok);
const observedUiScenarios = [...uiScenarios.values()].map((scenario) => ({ name: scenario.name, modelRequests: scenario.modelRequests, fixtureFailures: scenario.fixtureFailures,
  outcome: scenario.outcome ?? 'no-tool-result-observed', remoteResultCharacters: scenario.remoteResultCharacters, finalMarker: scenario.finalMarker }));
const verificationOk = fixtureFailures === 0 && (uiMode ? observedUiScenarios.every((scenario) => scenario.fixtureFailures === 0) : checks.length === 3);
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), runId, apiOrigin: apiUrl.origin, model: { kind: 'deterministic_local_http_fixture', realInference: false, origin: fixtureOrigin },
  fixtureFailures,
  ...(uiMode ? { mode: 'ui', uiStopReason, observedUiScenarios, browserVerification: 'This process only observes fixture requests. Browser SSE, approval cards, and persisted history require separate UI verification.' } : {}),
  checks, cleanup, auditRetention: 'Approval and trace audit rows remain under the normal application retention policy; only this run model connections and conversations were removed.',
  ok: !fatal && verificationOk && cleanupOk }, null, 2));
if (fatal || !verificationOk || !cleanupOk) process.exitCode = 1;
}
try { await main(); }
catch {
  console.error('Agent acceptance smoke failed during setup or cleanup; verify the local environment and fixture prerequisites. Response bodies and raw errors are omitted.');
  process.exitCode = 1;
}
