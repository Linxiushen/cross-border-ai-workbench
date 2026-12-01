#!/usr/bin/env node
// Local read/rejection smoke. Does not submit models, emails or ingestion work.
import assert from 'node:assert/strict';

const base = process.env.TEST_API_BASE || 'http://localhost:3001/api/v1';
assert(['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname), 'Local API required');
assert(process.env.TEST_ACCESS_TOKEN || (process.env.TEST_EMAIL && process.env.TEST_PASSWORD), 'Set TEST_ACCESS_TOKEN or explicit TEST_EMAIL and TEST_PASSWORD');
const checks = [];
let failed = false;
async function probe(name, path, expected, options = {}, validate) {
  const response = await fetch(`${base}${path}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  let contractPassed = true;
  if (response.status === expected && validate) {
    try { contractPassed = validate(await response.json()) === true; }
    catch { contractPassed = false; }
  } else await response.body?.cancel();
  const passed = response.status === expected && contractPassed;
  checks.push({ name, passed, status: response.status });
  if (!passed) failed = true;
}
try {
  await probe('liveness', '/health/live', 200, {}, body => body?.status === 'live');
  await probe('readiness', '/health/ready', 200, {}, body => body?.ready === true && body?.db?.ok === true && body?.storage?.ok === true);
  await probe('unauthenticated-workspace', '/workstation/projects', 401);
  let accessToken = process.env.TEST_ACCESS_TOKEN;
  if (!accessToken) {
    const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: process.env.TEST_EMAIL, password: process.env.TEST_PASSWORD }), redirect: 'error', signal: AbortSignal.timeout(10_000) });
    assert.equal(login.status, 201, 'Local fixture login failed');
    accessToken = (await login.json()).accessToken;
  }
  assert.equal(typeof accessToken, 'string');
  const headers = { Authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  await probe('authenticated-profile', '/auth/me', 200, { headers }, body => typeof body?.userId === 'string' && typeof body?.tenantId === 'string');
  await probe('project-list', '/workstation/projects', 200, { headers }, Array.isArray);
  await probe('task-list', '/workstation/tasks', 200, { headers }, Array.isArray);
  await probe('gateway-connections', '/model-gateway/connections', 200, { headers }, Array.isArray);
  await probe('knowledge-list', '/rag/docs', 200, { headers }, Array.isArray);
  await probe('evaluation-list', '/eval/runs', 200, { headers }, Array.isArray);
  await probe('invalid-billing-cursor', '/billing/ledger?cursor=invalid', 400, { headers });
  await probe('overflow-audit-cursor', '/audit?cursor=9223372036854775808', 400, { headers });
  for (const [name, path, status, body] of [
    ['private-ingestion', '/ingestion/url', 400, { url: 'http://127.0.0.1/private' }],
    ['foreign-pdf-ingestion', '/ingestion/pdf', 404, { s3Url: 'https://example.com/not-an-owned-asset.pdf' }],
    ['empty-knowledge-query', '/rag/retrieve', 400, { query: '' }],
    ['eval-requires-connection', '/eval/run', 400, { datasetId: '00000000-0000-4000-8000-000000000000' }],
  ]) await probe(name, path, status, { method: 'POST', headers, body: JSON.stringify(body) });
} catch (error) {
  failed = true;
  checks.push({ name: 'smoke', passed: false, error: error?.name || 'Error' });
}
console.log(JSON.stringify({ passed: !failed, providerCalls: 0, passwordLoginTested: !process.env.TEST_ACCESS_TOKEN, checks }, null, 2));
process.exitCode = failed ? 1 : 0;
