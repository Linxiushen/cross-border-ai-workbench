import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { createCipheriv, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { configureModelKey, loadModelKeyEnv } from './configure-model-key.mjs';

async function fixture(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'model-key-test-'));
  await mkdir(join(workspace, 'apps/api'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));
  return { workspace, path: join(workspace, 'apps/api/.env.gateway') };
}
const empty = async () => ({ ciphertexts: [], byokCount: 0 });
const encrypt = key => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), nonce);
  const ciphertext = Buffer.concat([cipher.update('LOCAL_TEST_CREDENTIAL'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64');
};

test('check mode is read-only when the key is missing', async t => {
  const f = await fixture(t);
  const report = await configureModelKey({ workspace: f.workspace, overrides: {}, checkOnly: true, readState: empty });
  assert.equal(report.status, 'missing-key');
  await assert.rejects(access(f.path));
});

test('generates a stable random 256-bit key exclusively without exposing it in the report', async t => {
  const f = await fixture(t);
  const report = await configureModelKey({ workspace: f.workspace, overrides: {}, readState: empty });
  assert.equal(report.status, 'created');
  const file = await readFile(f.path, 'utf8');
  const key = parseEnv(file).MODEL_GATEWAY_MASTER_KEY;
  assert.match(key, /^[a-f\d]{64}$/);
  assert.equal(JSON.stringify(report).includes(key), false);
  assert.equal((await configureModelKey({ workspace: f.workspace, overrides: {}, readState: empty })).status, 'already-configured');
  assert.equal(await readFile(f.path, 'utf8'), file);
});

test('never rotates a missing original key when encrypted gateway, MCP or BYOK records exist', async t => {
  const f = await fixture(t);
  for (const state of [{ ciphertexts: ['encrypted'], byokCount: 0 }, { ciphertexts: [], byokCount: 1 }]) {
    const report = await configureModelKey({ workspace: f.workspace, overrides: {}, readState: async () => state });
    assert.equal(report.status, 'original-key-required');
    assert.equal(JSON.stringify(report).includes('encrypted"'), false);
    await assert.rejects(access(f.path));
  }
});

test('database failure is closed and sanitized instead of generating a replacement key', async t => {
  const f = await fixture(t);
  const secret = 'DATABASE_URL_WITH_PRIVATE_PASSWORD';
  const report = await configureModelKey({ workspace: f.workspace, overrides: {}, readState: async () => { throw new Error(secret); } });
  assert.equal(report.status, 'database-unverified');
  assert.equal(JSON.stringify(report).includes(secret), false);
  await assert.rejects(access(f.path));
});

test('preserves an existing file even when it contains no usable key', async t => {
  const f = await fixture(t);
  await writeFile(f.path, '# operator-owned configuration\n');
  assert.equal((await configureModelKey({ workspace: f.workspace, overrides: {}, readState: empty })).status, 'existing-file');
  assert.equal(await readFile(f.path, 'utf8'), '# operator-owned configuration\n');
});

test('rejects invalid or mismatched existing keys without exposing or replacing them', async t => {
  const f = await fixture(t);
  assert.equal((await configureModelKey({ workspace: f.workspace, overrides: { MODEL_GATEWAY_MASTER_KEY: 'short' }, readState: empty })).status, 'invalid-key');
  const original = randomBytes(32).toString('hex');
  const wrong = randomBytes(32).toString('hex');
  const report = await configureModelKey({ workspace: f.workspace, overrides: { MODEL_GATEWAY_MASTER_KEY: wrong }, readState: async () => ({ ciphertexts: [encrypt(original)], byokCount: 0 }) });
  assert.equal(report.status, 'original-key-required');
  assert.equal(JSON.stringify(report).includes(wrong), false);
  await assert.rejects(access(f.path));
});

test('retains a compatible existing BYOK fallback instead of creating a different gateway key', async t => {
  const f = await fixture(t);
  const original = randomBytes(32).toString('hex');
  const report = await configureModelKey({ workspace: f.workspace, overrides: { BYOK_MASTER_KEY: original }, readState: async () => ({ ciphertexts: [encrypt(original)], byokCount: 1 }) });
  assert.equal(report.status, 'already-configured');
  await assert.rejects(access(f.path));
});

test('environment precedence matches API-local .env over .env.gateway and process over both', async t => {
  const f = await fixture(t);
  await writeFile(f.path, 'MODEL_GATEWAY_MASTER_KEY=gateway-file-key-12345678\n');
  await writeFile(join(f.workspace, 'apps/api/.env'), 'MODEL_GATEWAY_MASTER_KEY=api-file-key-12345678\n');
  assert.equal((await loadModelKeyEnv(f.workspace, {})).MODEL_GATEWAY_MASTER_KEY, 'api-file-key-12345678');
  assert.equal((await loadModelKeyEnv(f.workspace, { MODEL_GATEWAY_MASTER_KEY: 'process-key-12345678' })).MODEL_GATEWAY_MASTER_KEY, 'process-key-12345678');
});
