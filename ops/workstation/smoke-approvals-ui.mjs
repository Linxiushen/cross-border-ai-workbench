/** Real approval-record UI fixture, NOT an Agent/model/tool execution test.
 * Run from the repository root with Node and existing API build/dependencies.
 * Supply WORKSTATION_SMOKE_EMAIL / WORKSTATION_SMOKE_PASSWORD and DATABASE_URL.
 * Optionally set WORKSTATION_SMOKE_ENV_FILE to an existing API env file;
 * WORKSTATION_SMOKE_API defaults to http://localhost:3001/api/v1/ and
 * WORKSTATION_SMOKE_WEB defaults to http://localhost:3000/.
 * Nothing changes network policy, service configuration, or existing user data.
 * Type finish or press Ctrl+C for cleanup; a 10-minute deadline also cleans up.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';

if (process.env.WORKSTATION_SMOKE_ENV_FILE) process.loadEnvFile(process.env.WORKSTATION_SMOKE_ENV_FILE);
if (!process.env.WORKSTATION_SMOKE_EMAIL || !process.env.WORKSTATION_SMOKE_PASSWORD || !process.env.DATABASE_URL) {
  throw new Error('Set WORKSTATION_SMOKE_EMAIL, WORKSTATION_SMOKE_PASSWORD and DATABASE_URL (or WORKSTATION_SMOKE_ENV_FILE)');
}
const api = loopback(process.env.WORKSTATION_SMOKE_API || 'http://localhost:3001/api/v1/');
if (!api.pathname.endsWith('/')) api.pathname += '/';
const web = loopback(process.env.WORKSTATION_SMOKE_WEB || 'http://localhost:3000/');
const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaClient } = requireApi('@prisma/client');
const { ApprovalService } = requireApi('./dist/src/modules/agent/runtime/approval.service.js');
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } }, log: [] });
const approvalService = new ApprovalService(prisma);
const runId = randomUUID();
const runTag = runId.replaceAll('-', '').slice(0, 12).replace(/\d/g, (digit) => String.fromCharCode(97 + Number(digit)));
const conversationId = randomUUID();
const title = `UI fixture ${runTag}`;
const messageIds = [randomUUID(), randomUUID()];
const approvals = [];
const waiters = [];
const waiterAbort = new AbortController();
const cleanup = [];
let identity;
let token;
let conversationCreated = false;
let stage = 'login';
let failure;
let stopReason;
let observed = [];

function loopback(value) {
  const url = new URL(value);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Only a loopback URL without embedded credentials is accepted');
  return url;
}
function assert(value, message) { if (!value) throw new Error(message); }
function uuid(value) { return typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value); }
async function call(path, options = {}) {
  const response = await fetch(new URL(path, api), { ...options, signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Local API returned HTTP ${response.status}`); }
  return response.json();
}
function waitForFinish() {
  return new Promise((resolve) => {
    const stdin = createInterface({ input: process.stdin, terminal: false });
    let stopping = false;
    const stop = (reason) => {
      if (stopping) return;
      stopping = true; clearTimeout(deadline);
      process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate);
      stdin.close(); process.stdin.pause(); resolve(reason);
    };
    const interrupt = () => stop('SIGINT');
    const terminate = () => stop('SIGTERM');
    const deadline = setTimeout(() => stop('10-minute-deadline'), 600_000);
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
    stdin.on('line', (line) => { if (line.trim() === 'finish') stop('stdin-finish'); });
    // A closed runner stdin is not a request to abandon browser verification.
  });
}

try {
  const login = await call('auth/login', { method: 'POST', body: JSON.stringify({ email: process.env.WORKSTATION_SMOKE_EMAIL, password: process.env.WORKSTATION_SMOKE_PASSWORD }) });
  assert(login.accessToken && uuid(login.user?.id) && uuid(login.user?.tenantId), 'Login did not return a tenant identity');
  token = login.accessToken; identity = { userId: login.user.id, tenantId: login.user.tenantId };
  stage = 'database-identity-check';
  const dbUser = await prisma.user.findUnique({ where: { id: identity.userId }, select: { id: true, tenantId: true, email: true } });
  assert(dbUser && dbUser.tenantId === identity.tenantId && dbUser.email === login.user.email, 'Database and API login identities do not match');
  stage = 'fixture-conversation';
  await prisma.$transaction(async (tx) => {
    await tx.conversation.create({ data: { id: conversationId, ...identity, title, lastMessageAt: new Date() } });
    await tx.message.createMany({ data: [
      { id: messageIds[0], conversationId, role: 'user', content: { text: `UI-FIXTURE ${runTag}：仅验收审批按钮与过期状态，不运行 Agent、模型或工具。` } },
      { id: messageIds[1], conversationId, role: 'assistant', model: 'UI-fixture-no-inference', content: {
        text: '审批 UI 验收记录（本地 fixture）\n\n下方三个真实审批记录分别用于「允许」「拒绝」和「45 秒自动过期」。即使点击允许，也不会运行任何工具、模型或网络任务。请只操作审批卡，不发送新任务；完成后本轮临时记录会被移除。',
        fixture: true, noExecution: true,
      } },
    ] });
  });
  conversationCreated = true;
  stage = 'fixture-approval-records';
  for (const scenario of ['approve', 'reject', 'expire']) {
    const timeoutMs = scenario === 'expire' ? 45_000 : 300_000;
    const toolName = `UI-fixture_no-execution_${scenario}`;
    const created = await approvalService.createPending({ ...identity, conversationId, toolName, toolUseId: `ui_fixture_${runTag}_${scenario}`,
      toolInput: { fixture: true, noExecution: true, scenario, runTag },
      reason: 'UI fixture only. No Agent loop, model inference, tool execution, or external network request.', timeoutMs });
    approvals.push({ scenario, toolName, approvalId: created.approvalId, expiresAt: created.expiresAt });
    // The real service polls decisions made by the existing API process, and
    // persists expiry itself. No continuation executes a tool after approval.
    waiters.push(approvalService.waitFor(created.approvalId, timeoutMs, waiterAbort.signal).then(
      (decision) => ({ scenario, status: decision.status }),
      (error) => ({ scenario, status: /^approval_(expired|timeout)$/.test(error?.message) ? 'expired' : 'stopped' }),
    ));
  }
  stage = 'fixture-api-visibility';
  const pending = await call(`agent/conversations/${conversationId}/approvals`);
  assert(approvals.every((approval) => pending.some((row) => row.id === approval.approvalId && row.toolName === approval.toolName)), 'Created records are not visible through the authenticated API');
  const conversationUrl = new URL(`/chat?c=${encodeURIComponent(conversationId)}`, web).href;
  console.log(JSON.stringify({ type: 'approval-ui-fixture-ready', runId, runTag, syntheticFixture: true, agentLoopVerified: false, realInference: false, toolExecution: false,
    conversationId, conversationUrl, approvals, expiresInSeconds: 600,
    instruction: 'Open conversationUrl while logged into this account. Allow the approve card, reject the reject card, and leave expire untouched for 45 seconds. This verifies approval UI only. Type finish on stdin for scoped cleanup.' }, null, 2));
  stage = 'browser-approval-ui'; stopReason = await waitForFinish();
} catch {
  // Do not print Prisma connection diagnostics, raw responses, email or tokens.
  failure = { stage, message: 'Approval UI fixture could not complete this stage; no model or tool was executed.' };
} finally {
  if (identity && approvals.length) {
    try {
      const rows = await prisma.toolApprovalRequest.findMany({ where: { id: { in: approvals.map((item) => item.approvalId) }, ...identity, conversationId }, select: { id: true, status: true, toolName: true } });
      observed = approvals.map((item) => ({ scenario: item.scenario, approvalId: item.approvalId, status: rows.find((row) => row.id === item.approvalId && row.toolName === item.toolName)?.status ?? 'missing' }));
    } catch { cleanup.push({ kind: 'approval-observation', ok: false }); }
  }
  waiterAbort.abort(); await Promise.allSettled(waiters);
  if (identity && conversationCreated) {
    try {
      await prisma.$transaction(async (tx) => {
        for (const item of approvals) {
          const removed = await tx.toolApprovalRequest.deleteMany({ where: { id: item.approvalId, ...identity, conversationId, toolName: item.toolName, toolUseId: `ui_fixture_${runTag}_${item.scenario}` } });
          cleanup.push({ kind: 'fixture-approval', id: item.approvalId, ok: removed.count === 1 });
        }
        const own = await tx.conversation.findFirst({ where: { id: conversationId, ...identity, title }, select: { id: true } });
        assert(own, 'Fixture conversation identity changed');
        const otherMessages = await tx.message.count({ where: { conversationId, id: { notIn: messageIds } } });
        const forks = await tx.conversation.count({ where: { parentConversationId: conversationId } });
        if (otherMessages || forks) { cleanup.push({ kind: 'fixture-conversation', id: conversationId, ok: false, retainedBecause: 'New messages or forks were added; preserve them.' }); return; }
        await tx.message.deleteMany({ where: { conversationId, id: { in: messageIds } } });
        const removed = await tx.conversation.deleteMany({ where: { id: conversationId, ...identity, title } });
        cleanup.push({ kind: 'fixture-conversation', id: conversationId, ok: removed.count === 1 });
      });
    } catch { cleanup.push({ kind: 'fixture-cleanup', ok: false }); }
  }
  await prisma.$disconnect();
}
const expected = { approve: 'approved', reject: 'rejected', expire: 'expired' };
const approvalRecordsMatchedExpected = observed.length === 3 && observed.every((item) => item.status === expected[item.scenario]);
const ok = !failure && approvalRecordsMatchedExpected && cleanup.every((item) => item.ok);
console.log(JSON.stringify({ type: 'approval-ui-fixture-result', checkedAt: new Date().toISOString(), runId, stopReason, syntheticFixture: true,
  agentLoopVerified: false, realInference: false, toolExecution: false, observed, approvalRecordsMatchedExpected, cleanup, ...(failure ? { failure } : {}), ok,
  verificationLimit: 'Real approval records and API decisions only. Browser rendering requires separate visual confirmation; no Agent SSE, inference or tool loop was exercised.' }, null, 2));
if (!ok) process.exitCode = 1;
