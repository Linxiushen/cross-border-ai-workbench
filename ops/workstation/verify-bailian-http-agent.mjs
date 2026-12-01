#!/usr/bin/env node
// Opt-in acceptance through the running local API, real Postgres, and Bailian.
// Default invocation neither loads credentials nor connects to any service.
import { createHmac, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadDoctorEnv } from '../doctor.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const flag = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const modelId = 'qwen-plus';
const providerBaseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const sample = { sellPrice: 29.99, productCost: 8, freightPerUnit: 2, weightOz: 8,
  category: 'home & kitchen', adCostPerUnit: 3, refundRatePct: 2 };
const generation = { toolCalling: true, contextWindowTokens: 16_000, maxInputTokens: 14_000,
  maxOutputTokens: 512, enableThinking: false, outputTokenParameter: 'max_completion_tokens' };

class AcceptanceFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}

async function main() {
  const tenantId = randomUUID(), userId = randomUUID();
  const marker = `Disposable Bailian HTTP acceptance ${randomUUID()}`;
  const email = `${userId}@bailian-http-acceptance.local`;
  const report = { startedAt: new Date().toISOString(), modelId, providerBaseUrl, generation,
    passed: false, stage: 'configuration', checks: [], eventTypes: [], timings: {},
    tokensIn: 0, tokensOut: 0, cleanup: { completed: false },
    scope: { tenantId, userId }, note: 'Synthetic USD inputs only; fee table estimates are not live seller data. Real provider usage may incur charges.' };
  let prisma, Prisma, token, apiKey, streamReader, conversationId, connectionId;
  const controller = new AbortController();
  const started = performance.now();
  const timer = setTimeout(() => controller.abort(new Error('acceptance_deadline')), 45_000);
  const onInterrupt = () => controller.abort(new Error('acceptance_interrupted'));
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onInterrupt);
  const elapsed = () => Math.round(performance.now() - started);
  const check = (condition, code) => {
    if (!condition) throw new AcceptanceFailure(code);
    report.checks.push(code);
  };
  const countTokens = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 2_000_000 ? value : 0;

  // Both tenant and user IDs are generated above. Cleanup never accepts IDs
  // from arguments, provider payloads, or existing business accounts.
  async function cleanup() {
    if (!prisma) { report.cleanup = { completed: true, created: false }; return; }
    const owned = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    if (!owned) { report.cleanup = { completed: true, created: false }; return; }
    if (owned.name !== marker) throw new AcceptanceFailure('cleanup_scope_marker_mismatch');
    report.cleanup.stage = 'fence';
    await prisma.$transaction(async (db) => {
      await db.conversation.updateMany({ where: { tenantId, userId }, data: { activeRunId: null, activeRunLeaseUntil: null } });
      await db.agentRunLease.updateMany({ where: { tenantId, userId, status: 'running' },
        data: { status: 'canceled', expiresAt: new Date(), finishedAt: new Date() } });
    }, { timeout: 10_000 });
    // Let disconnect/trace/audit finalizers observe the fence before removal.
    await delay(300);
    const models = Prisma.dmmf.datamodel.models;
    const scoped = models.filter((model) => model.name !== 'Tenant' && model.fields.some((field) => field.name === 'tenantId' || field.name === 'userId'));
    const delegate = (db, name) => db[name[0].toLowerCase() + name.slice(1)];
    const scope = (model) => model.fields.some((field) => field.name === 'tenantId') ? { tenantId } : { userId };
    const deleted = {};
    report.cleanup.stage = 'delete_scoped_rows';
    await prisma.$transaction(async (db) => {
      // Messages inherit scope through Conversation rather than tenantId.
      const messages = await db.message.deleteMany({ where: { conversation: { tenantId, userId } } });
      if (messages.count) deleted.Message = messages.count;
      const populated = [];
      for (const model of scoped) {
        const count = await delegate(db, model.name).count({ where: scope(model) });
        if (count) populated.push(model);
      }
      // Derive FK deletion order from the installed Prisma schema. This covers
      // traces/spans, ledger/holds, rate policies/violations, memberships, and
      // future tenant-scoped side tables without broad or unscoped deletes.
      const remaining = new Map(populated.map((model) => [model.name, model]));
      while (remaining.size) {
        const referenced = new Set([...remaining.values()].flatMap((model) => model.fields
          .filter((field) => field.kind === 'object' && field.relationFromFields?.length && field.type !== model.name)
          .map((field) => field.type)));
        const leaves = [...remaining.values()].filter((model) => !referenced.has(model.name));
        if (!leaves.length) throw new AcceptanceFailure('cleanup_dependency_cycle');
        for (const model of leaves) {
          const result = await delegate(db, model.name).deleteMany({ where: scope(model) });
          deleted[model.name] = result.count;
          remaining.delete(model.name);
        }
      }
      const tenant = await db.tenant.deleteMany({ where: { id: tenantId, name: marker } });
      if (tenant.count !== 1) throw new AcceptanceFailure('cleanup_tenant_delete_mismatch');
      deleted.Tenant = tenant.count;
    }, { timeout: 20_000, maxWait: 5_000 });
    await delay(150);
    report.cleanup.stage = 'verify_zero_remaining';
    const remaining = {};
    for (const model of scoped) {
      const count = await delegate(prisma, model.name).count({ where: scope(model) });
      if (count) remaining[model.name] = count;
    }
    if (conversationId) {
      const count = await prisma.message.count({ where: { conversationId } });
      if (count) remaining.Message = count;
    }
    const tenants = await prisma.tenant.count({ where: { id: tenantId } });
    if (tenants) remaining.Tenant = tenants;
    report.cleanup = { completed: Object.keys(remaining).length === 0, deleted, remaining };
    if (!report.cleanup.completed) throw new AcceptanceFailure('cleanup_rows_remaining');
  }

  try {
    const allowedArgs = args.every((arg) => arg === '--run' || arg.startsWith('--api-url='));
    check(allowedArgs, 'arguments_valid');
    const env = await loadDoctorEnv(root);
    const base = new URL(flag('api-url', env.PLATFORM_TEST_API_URL || 'http://localhost:3001/api/v1/'));
    const database = new URL(env.DATABASE_URL);
    check(['http:', 'https:'].includes(base.protocol) && loopback.has(base.hostname) && !base.username && !base.password && !base.search && !base.hash &&
      base.pathname.replace(/\/+$/, '') === '/api/v1', 'local_api_origin_valid');
    check(['postgres:', 'postgresql:'].includes(database.protocol) && loopback.has(database.hostname), 'local_database_origin_valid');
    base.pathname = '/api/v1/';
    check(typeof env.JWT_SECRET === 'string' && env.JWT_SECRET.length >= 16, 'jwt_secret_configured');
    const masterKey = env.MODEL_GATEWAY_MASTER_KEY || env.BYOK_MASTER_KEY;
    check(typeof masterKey === 'string' && masterKey.length >= 16, 'gateway_master_key_configured');
    process.env.MODEL_GATEWAY_MASTER_KEY = masterKey;
    const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
    ({ Prisma } = apiRequire('@prisma/client'));
    const { PrismaClient } = apiRequire('@prisma/client');
    const { GatewaySecretsService } = apiRequire('./dist/modules/model-gateway/gateway-secrets.service.js');
    const credentialText = await readFile(resolve(root, '.logs/bailian-live-credential.json'), 'utf8');
    check(credentialText.length < 16_384, 'encrypted_credential_size_valid');
    const credential = JSON.parse(credentialText);
    check(credential.type === 'gateway-encrypted' && typeof credential.encryptedApiKey === 'string', 'encrypted_credential_format_valid');
    const secrets = new GatewaySecretsService();
    apiKey = secrets.decrypt(credential.encryptedApiKey);
    check(typeof apiKey === 'string' && apiKey.length >= 8 && apiKey.length <= 4096 && !/[\x00-\x20\x7f]/.test(apiKey), 'credential_decrypted');
    prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } }, log: [] });
    const now = Math.floor(Date.now() / 1000);
    const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: userId, tenant_id: tenantId, email, type: 'access', iat: now, exp: now + 120 })).toString('base64url');
    token = `${head}.${body}.${createHmac('sha256', env.JWT_SECRET).update(`${head}.${body}`).digest('base64url')}`;
    async function request(path, { method = 'GET', data, sse = false } = {}) {
      const response = await fetch(new URL(path, base), { method, redirect: 'error', signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
      if (!response.ok) {
        report.httpFailure = { endpoint: path === 'agent/converse' ? 'agent/converse' : path, status: response.status };
        await response.body?.cancel();
        throw new AcceptanceFailure('local_api_http_error');
      }
      return sse ? response : response.json();
    }

    report.stage = 'readiness';
    const ready = await request('health/ready');
    check(ready.ready === true, 'local_api_ready');
    report.stage = 'provision';
    await prisma.$transaction(async (db) => {
      await db.tenant.create({ data: { id: tenantId, name: marker } });
      await db.user.create({ data: { id: userId, tenantId, email, displayName: 'Disposable live acceptance' } });
      await db.membership.create({ data: { tenantId, userId, role: 'owner' } });
      await db.creditLedgerEntry.create({ data: { tenantId, userId, delta: 100, balanceAfter: 100,
        reason: 'gift', refType: 'disposable-live-acceptance', metadata: { synthetic: true } } });
    }, { timeout: 10_000 });
    report.stage = 'connection';
    const connection = await request('model-gateway/connections', { method: 'POST', data: {
      name: 'Disposable Bailian HTTP Agent acceptance', source: 'dashscope', protocol: 'openai_chat_completions',
      baseUrl: providerBaseUrl, apiKey, defaultModel: modelId,
      modelConfigs: [{ modelId, ...generation }],
    } });
    connectionId = connection.id;
    check(typeof connectionId === 'string', 'connection_created_through_http');
    const stored = await prisma.tenantModelConnection.findFirst({ where: { id: connectionId, tenantId } });
    check(stored?.encryptedApiKey && secrets.decrypt(stored.encryptedApiKey) === apiKey && !JSON.stringify(connection).includes(apiKey) && !('encryptedApiKey' in connection), 'connection_credential_encrypted_and_withheld');
    const declared = connection.modelCapabilities?.find((item) => item.modelId === modelId);
    check(declared?.maxOutputTokens === 512 && declared?.maxInputTokens === 14_000 && declared?.contextWindowTokens === 16_000 &&
      declared?.enableThinking === false && declared?.outputTokenParameter === 'max_completion_tokens' && declared?.toolCallingVerified === false,
    'connection_budget_and_unverified_state_persisted');

    report.stage = 'agent_sse';
    const streamStarted = performance.now();
    const response = await request('agent/converse', { method: 'POST', sse: true, data: {
      connectionId, modelId, profileId: 'analysis', skillKeys: ['unit-economics'],
      text: `这是一次有界工程验收，所有数字都是纯测试输入，不是客户数据。只调用一次 fba_profit_calculator，参数必须为 ${JSON.stringify(sample)}。` +
        '站点美国、币种USD、单件口径、不含销售税；除已给广告和退款损失外其他税费按本次测试明确设为0，FBA和佣金仅采用工具内估算费率。' +
        '不要使用其他工具，不联网，不检索，不读写文件，不导出、不做敏感性情景，不委派子任务。收到工具结果后用不超过120字报告单件净利润、净利率和保本ACOS，说明费率为估算，然后结束。',
    } });
    check(response.headers.get('content-type')?.includes('text/event-stream') && response.body, 'agent_returns_real_sse');
    streamReader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', streamBytes = 0, frames = 0, finalText = '', done = false, endTurn = false, resolved = false, usageEvents = 0;
    const tools = new Map(), inputs = new Map(), results = [];
    const eventTypes = new Set();
    const acceptEvent = (data) => {
      if (!data || data === '[DONE]') return;
      if (++frames > 2000) throw new AcceptanceFailure('sse_event_limit_exceeded');
      const event = JSON.parse(data);
      if (typeof event.type !== 'string' || !/^[a-z_]{1,64}$/.test(event.type)) throw new AcceptanceFailure('invalid_sse_event_type');
      if (/reasoning|signature|encrypted/.test(event.type) || ['reasoning_content', 'reasoningContent', 'reasoning_details', 'encrypted_content'].some((key) => key in event)) throw new AcceptanceFailure('private_reasoning_exposed');
      eventTypes.add(event.type);
      report.eventTypes = [...eventTypes];
      report.timings.firstEventMs ??= Math.round(performance.now() - streamStarted);
      if (typeof event.conversationId === 'string') {
        if (conversationId && event.conversationId !== conversationId) throw new AcceptanceFailure('conversation_scope_changed');
        conversationId = event.conversationId;
      }
      if (event.type === 'model_resolved') {
        if (event.connectionId !== connectionId || event.modelId !== modelId || event.protocol !== 'openai_chat_completions') throw new AcceptanceFailure('resolved_model_mismatch');
        resolved = true;
        report.timings.modelResolvedMs ??= Math.round(performance.now() - streamStarted);
      }
      if (event.type === 'context_window' && Number.isFinite(event.inputLimitTokens) && event.inputLimitTokens > 14_000) throw new AcceptanceFailure('input_budget_exceeded');
      if (event.type === 'model_usage') { usageEvents++; report.tokensIn += countTokens(event.tokensIn); report.tokensOut += countTokens(event.tokensOut); }
      if (event.type === 'text_delta' && typeof event.delta === 'string') {
        finalText += event.delta;
        if (finalText.length > 16_384) throw new AcceptanceFailure('assistant_text_limit_exceeded');
        if (event.delta.trim()) report.timings.firstVisibleTextMs ??= Math.round(performance.now() - streamStarted);
      }
      if (event.type === 'tool_use_start') {
        if (event.name !== 'fba_profit_calculator' || tools.size !== 0) throw new AcceptanceFailure('unexpected_or_repeated_tool');
        tools.set(event.toolUseId, event.name);
      }
      if (event.type === 'tool_use_input_complete') inputs.set(event.toolUseId, event.input);
      if (event.type === 'tool_result') {
        if (!tools.has(event.toolUseId) || results.length !== 0) throw new AcceptanceFailure('unexpected_tool_result');
        results.push(event);
        report.timings.firstToolResultMs ??= Math.round(performance.now() - streamStarted);
      }
      if (['tool_error', 'tool_approval_request'].includes(event.type)) throw new AcceptanceFailure('tool_failed_or_requested_approval');
      if (event.type === 'message_complete') {
        if (event.stopReason === 'end_turn') endTurn = true;
        else if (event.stopReason !== 'tool_use') throw new AcceptanceFailure('agent_turn_not_completed');
      }
      if (event.type === 'done') done = true;
      report.lastEvent = event.type;
    };
    while (true) {
      const next = await streamReader.read();
      if (next.done) { buffer += decoder.decode(); break; }
      streamBytes += next.value.byteLength;
      if (streamBytes > 1024 * 1024) throw new AcceptanceFailure('sse_size_limit_exceeded');
      buffer += decoder.decode(next.value, { stream: true });
      if (buffer.length > 131_072) throw new AcceptanceFailure('sse_frame_limit_exceeded');
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        acceptEvent(data);
      }
    }
    check(!buffer.trim(), 'sse_frames_complete');
    report.timings.streamMs = Math.round(performance.now() - streamStarted);
    check(resolved && endTurn && done && report.lastEvent === 'done', 'model_resolved_end_turn_and_done_received');
    check(tools.size === 1 && results.length === 1, 'exactly_one_local_calculator_executed');
    const input = inputs.get([...tools.keys()][0]);
    check(input && Object.entries(sample).every(([key, value]) => input[key] === value), 'calculator_received_exact_synthetic_inputs');
    check(results[0].output?.result?.netProfit === 8.69 && results[0].provenance?.source === 'estimated', 'calculator_returned_correct_estimated_fee_result');
    check(finalText.includes('8.69'), 'model_continuation_read_calculator_result');
    report.modelCalls = usageEvents;
    check(usageEvents === 2 && report.tokensIn > 0 && report.tokensOut > 0, 'real_model_usage_received');

    report.stage = 'database_verification';
    const conversation = await prisma.conversation.findFirst({ where: { id: conversationId, tenantId, userId } });
    check(conversation && conversation.activeRunId === null && conversation.activeRunLeaseUntil === null, 'conversation_fence_released');
    const messages = await prisma.message.findMany({ where: { conversationId }, orderBy: { createdAt: 'asc' } });
    const assistant = messages.find((message) => message.role === 'assistant');
    check(messages.length === 2 && messages.some((message) => message.role === 'user') && assistant?.model === modelId &&
      assistant?.content?.connectionId === connectionId && assistant?.content?.failed !== true &&
      assistant?.content?.text?.trim() === finalText.trim() && assistant?.content?.toolResults?.length === 1 &&
      assistant.content.toolResults[0].name === 'fba_profit_calculator' && assistant.content.toolResults[0].output?.result?.netProfit === 8.69,
    'real_user_and_assistant_tool_results_persisted');
    const leases = await prisma.agentRunLease.findMany({ where: { tenantId, userId, conversationId } });
    check(leases.length === 1 && leases[0].status === 'succeeded' && leases[0].finishedAt, 'durable_run_lease_succeeded');
    const traces = await prisma.agentRunTrace.findMany({ where: { tenantId, conversationId }, include: { spans: true } });
    check(traces.length === 1 && traces[0].status === 'done' && traces[0].spans.length === 1 &&
      traces[0].spans[0].toolName === 'fba_profit_calculator' && traces[0].spans[0].status === 'ok', 'real_trace_and_calculator_span_persisted');
    report.persisted = { messages: messages.length, leases: leases.length, leaseStatus: leases[0].status,
      traces: traces.length, toolSpans: traces[0].spans.length, tokensIn: assistant.tokensIn, tokensOut: assistant.tokensOut };
    report.passed = true;
    report.stage = 'completed';
  } catch (error) {
    // No arbitrary error/response text, model output, JWT, headers or key hints.
    report.error = controller.signal.aborted ? 'deadline_or_interrupt_cancelled' : error instanceof AcceptanceFailure ? error.code : 'acceptance_stage_failed';
    report.passed = false;
  } finally {
    clearTimeout(timer);
    controller.abort(new Error('acceptance_finished'));
    await streamReader?.cancel().catch(() => undefined);
    streamReader?.releaseLock();
    token = undefined;
    apiKey = undefined;
    try { await cleanup(); }
    catch (error) {
      report.passed = false;
      report.cleanup = { ...report.cleanup, completed: false, error: error instanceof AcceptanceFailure ? error.code : 'scoped_cleanup_failed',
        recovery: 'Inspect only the generated scope IDs in this report. No existing business tenant is a cleanup target.' };
    }
    await prisma?.$disconnect().catch(() => { report.cleanup.disconnectFailed = true; });
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onInterrupt);
    report.timings.totalMs = elapsed();
    try {
      await mkdir(resolve(root, '.logs'), { recursive: true });
      await writeFile(resolve(root, '.logs/bailian-http-agent-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    } catch { report.reportWriteFailed = true; }
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed || !report.cleanup.completed) process.exitCode = 1;
  }
}

if (!args.includes('--run')) {
  console.log('Read-only default: no credentials loaded, no HTTP/DB requests, no writes.\n' +
    'Run explicitly: node ops/workstation/verify-bailian-http-agent.mjs --run\n' +
    'Optional local API: --api-url=http://localhost:3001/api/v1/\n' +
    'Uses one disposable tenant/user and qwen-plus through the real local Agent SSE API.\n' +
    'Real provider usage may incur charges. The run cancels after 45 seconds and cleans its exact generated scope.\n' +
    'Safe timing/token/event/count report: .logs/bailian-http-agent-report.json');
} else {
  await main();
}
