#!/usr/bin/env node
// Local, disposable HTTP/DB acceptance. Never calls model discovery or generation.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDoctorEnv } from '../doctor.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const env = await loadDoctorEnv(root);
const base = new URL(env.PLATFORM_TEST_API_URL || 'http://localhost:3001/api/v1/');
const database = new URL(env.DATABASE_URL);
if (![base.hostname, database.hostname].every((host) => ['localhost', '127.0.0.1', '[::1]'].includes(host))) {
  throw new Error('This acceptance script only operates on local API and database hosts.');
}
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
const { PrismaClient } = apiRequire('@prisma/client');
const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
const tenantIds = [randomUUID(), randomUUID()];
const userIds = [randomUUID(), randomUUID(), randomUUID()];
const checks = [];
const dummyKey = `platform-test-${randomUUID()}`;
function token(userId, tenantId) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ sub: userId, tenant_id: tenantId, email: `${userId}@platform-test.local`,
    type: 'access', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  return `${head}.${body}.${createHmac('sha256', env.JWT_SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
const owner = token(userIds[0], tenantIds[0]);
const viewer = token(userIds[1], tenantIds[0]);
const foreign = token(userIds[2], tenantIds[1]);
async function request(path, { auth = owner, method = 'GET', data, expected = 200 } = {}) {
  const response = await fetch(new URL(path, base), { method, signal: AbortSignal.timeout(20_000),
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  // Withhold response bodies from failures because connection responses can contain key hints.
  assert.equal(response.status, expected, `${method} ${path}: unexpected HTTP status`);
  return response.json();
}
function pass(label, assertion) { assert.ok(assertion, label); checks.push(label); }

try {
  await prisma.$transaction(async (tx) => {
    for (const id of tenantIds) await tx.tenant.create({ data: { id, name: 'Disposable platform HTTP acceptance' } });
    for (let index = 0; index < userIds.length; index++) {
      const tenantId = tenantIds[index === 2 ? 1 : 0];
      await tx.user.create({ data: { id: userIds[index], tenantId, email: `${userIds[index]}@platform-test.local` } });
      await tx.membership.create({ data: { userId: userIds[index], tenantId, role: index === 1 ? 'viewer' : 'owner' } });
    }
  });
  await request('information/sources', { auth: null, expected: 401 });
  checks.push('authentication required');
  const reader = await request('information/sources', { auth: viewer });
  pass('reader can read but cannot manage', reader.canManage === false);
  await request('information/preview', { auth: viewer, method: 'POST', data: { kind: 'link', url: 'https://example.com/ai-news' }, expected: 403 });
  checks.push('reader preview write denied');
  await request('information/preview', { method: 'POST', data: { kind: 'feed', url: 'http://127.0.0.1:3001/' }, expected: 400 });
  checks.push('private information URL rejected');
  const source = await request('information/sources', { method: 'POST', expected: 201,
    data: { kind: 'link', name: 'Disposable source', url: 'https://example.com/ai-news', inOpening: true } });
  const digest = await request('information/digest');
  pass('source persisted into opening digest', digest.items.some((item) => item.sourceId === source.id));
  await request('information/sources', { method: 'POST', expected: 409,
    data: { kind: 'link', name: 'Duplicate source', url: 'https://example.com/ai-news' } });
  checks.push('duplicate source rejected');
  const foreignDigest = await request('information/digest', { auth: foreign });
  pass('foreign tenant cannot read digest', foreignDigest.items.length === 0);
  await request(`information/sources/${source.id}`, { auth: foreign, method: 'PUT', data: { enabled: false }, expected: 404 });
  checks.push('foreign tenant cannot update source');
  await request(`information/sources/${source.id}`, { method: 'PUT', data: { inOpening: false } });
  const hidden = await request('information/digest');
  pass('opening switch persisted', hidden.items.length === 0);

  const connection = await request('model-gateway/connections', { method: 'POST', expected: 201, data: {
    name: 'Disposable protocol configuration', source: 'custom', protocol: 'openai_chat_completions',
    baseUrl: 'https://api.openai.com/v1', apiKey: dummyKey, defaultModel: 'verification-only',
    modelConfigs: [{ modelId: 'verification-only', toolCalling: true, vision: false,
      contextWindowTokens: 16384, maxInputTokens: 12000, maxOutputTokens: 512, enableThinking: false,
      outputTokenParameter: 'max_completion_tokens', reasoningEffort: 'low' }],
  } });
  const saved = await prisma.tenantModelConnection.findUniqueOrThrow({ where: { id: connection.id } });
  pass('credential encrypted at rest and withheld from API', saved.encryptedApiKey && saved.encryptedApiKey !== dummyKey &&
    !JSON.stringify(connection).includes(dummyKey) && !('encryptedApiKey' in connection));
  // Use a separate service instance and the persisted master key to prove restart-compatible decryption.
  process.env.MODEL_GATEWAY_MASTER_KEY = env.MODEL_GATEWAY_MASTER_KEY || env.BYOK_MASTER_KEY;
  const { GatewaySecretsService } = apiRequire('./dist/modules/model-gateway/gateway-secrets.service.js');
  pass('persisted encryption key decrypts saved credential', new GatewaySecretsService().decrypt(saved.encryptedApiKey) === dummyKey);
  const capability = connection.modelCapabilities.find((item) => item.modelId === 'verification-only');
  pass('per-model budget persisted without claiming verification', capability.contextWindowTokens === 16384 &&
    capability.maxOutputTokens === 512 && capability.toolCallingVerified === false);
  pass('input cap and explicit thinking false survive API and storage', capability.maxInputTokens === 12000 &&
    capability.enableThinking === false && saved.models[0].capabilities.maxInputTokens === 12000 &&
    saved.models[0].capabilities.enableThinking === false);
  const updated = await request(`model-gateway/connections/${connection.id}`, { method: 'PUT', data: {
    modelConfigs: [{ modelId: 'verification-only', contextWindowTokens: 32768, maxOutputTokens: 1024 }],
  } });
  pass('per-model budget is editable', updated.modelCapabilities.some((item) => item.contextWindowTokens === 32768 && item.maxOutputTokens === 1024));
  const foreignConnections = await request('model-gateway/connections', { auth: foreign });
  pass('foreign tenant cannot read model connection', foreignConnections.length === 0);
  await request(`model-gateway/connections/${connection.id}`, { auth: viewer, method: 'PUT', data: { enabled: false }, expected: 403 });
  checks.push('reader cannot modify model configuration');
  console.log(JSON.stringify({ passed: checks.length, checks, paidProviderCalls: 0 }));
} finally {
  // Only IDs generated by this run; no existing business records are removed.
  await prisma.$transaction([
    prisma.infoSource.deleteMany({ where: { tenantId: { in: tenantIds } } }),
    prisma.tenantModelConnection.deleteMany({ where: { tenantId: { in: tenantIds } } }),
    prisma.auditLog.deleteMany({ where: { tenantId: { in: tenantIds } } }),
    prisma.membership.deleteMany({ where: { userId: { in: userIds } } }),
    prisma.user.deleteMany({ where: { id: { in: userIds } } }),
    prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }),
  ]);
  await prisma.$disconnect();
}
