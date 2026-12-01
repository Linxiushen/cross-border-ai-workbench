import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configurationChecks, classifyMigrationStatus, summarize, loadDoctorEnv, collectDoctor, portOpen } from './doctor.mjs';
import { probeHealth } from './http-healthcheck.mjs';
import { parseDevSettings, assertPortAvailable, acquireSupervisorLock } from '../apps/api/scripts/dev.mjs';

const secrets = { DATABASE_URL: 'postgresql://operator:DO_NOT_PRINT_THIS_PASSWORD@127.0.0.1/test', JWT_SECRET: 'DO_NOT_PRINT_THIS_JWT_SECRET', S3_ENDPOINT: 'http://127.0.0.1:9000', S3_BUCKET: 'private-bucket-name', S3_ACCESS_KEY: 'DO_NOT_PRINT_ACCESS', S3_SECRET_KEY: 'DO_NOT_PRINT_SECRET', MODEL_GATEWAY_MASTER_KEY: 'DO_NOT_PRINT_MASTER_KEY' };
const response = body => async () => ({ ok: true, json: async () => body });

test('readiness requires ready=true even when the server returns HTTP 200', async () => {
  assert.deepEqual(await probeHealth('http://unused', 'ready', { fetchImpl: response({ ready: false, detail: secrets.DATABASE_URL }) }), { ok: false, reason: 'not_ready' });
  assert.deepEqual(await probeHealth('http://unused', 'ready', { fetchImpl: response({ ready: true }) }), { ok: true });
  assert.equal((await probeHealth('http://unused', 'ready', { fetchImpl: response({ ready: 'true' }) })).ok, false);
});

test('liveness and HTTP modes validate the intended contract', async () => {
  assert.equal((await probeHealth('http://unused', 'live', { fetchImpl: response({ status: 'live' }) })).ok, true);
  assert.equal((await probeHealth('http://unused', 'live', { fetchImpl: response({ status: 'degraded' }) })).ok, false);
  assert.equal((await probeHealth('http://unused', 'http', { fetchImpl: async () => ({ ok: true }) })).ok, true);
});

test('health errors never echo response data, URLs or exception details', async () => {
  const result = await probeHealth(secrets.DATABASE_URL, 'ready', { fetchImpl: async () => { throw new Error(secrets.S3_SECRET_KEY); } });
  assert.deepEqual(result, { ok: false, reason: 'unavailable' });
  const status = await probeHealth('http://unused', 'ready', { fetchImpl: async () => ({ ok: false }) });
  assert.deepEqual(status, { ok: false, reason: 'http_status' });
});

test('configuration reporting never includes secret values or connection URLs', () => {
  const report = JSON.stringify(configurationChecks({ ...secrets, AGENT_RUNTIME: 'anthropic' }));
  for (const value of Object.values(secrets)) assert.equal(report.includes(value), false);
  assert.equal(configurationChecks(secrets).some(check => check.status === 'fail'), false);
});

test('missing, placeholder and invalid URL configuration is actionable', () => {
  const checks = configurationChecks({ DATABASE_URL: 'file:///private.sqlite', JWT_SECRET: 'change_me_to_a_long_random_string', API_PORT: '0' });
  assert.equal(checks.find(check => check.id === 'env.S3_SECRET_KEY').message, 'missing');
  assert.equal(checks.find(check => check.id === 'security.jwt').status, 'fail');
  assert.equal(checks.find(check => check.id === 'format.DATABASE_URL').status, 'fail');
  assert.equal(checks.find(check => check.id === 'format.API_PORT').status, 'fail');
});

test('production requires a persistent BYOK key even if a gateway key exists', () => {
  assert.equal(configurationChecks({ ...secrets, NODE_ENV: 'production' }).find(check => check.id === 'security.byok').status, 'fail');
  assert.equal(configurationChecks({ ...secrets, NODE_ENV: 'production', BYOK_MASTER_KEY: 'a'.repeat(64) }).some(check => check.id === 'security.byok'), false);
});

test('migration status distinguishes healthy, pending, failed and unavailable without exposing logs', () => {
  assert.equal(classifyMigrationStatus({ code: 0, stdout: 'Database schema is up to date!' }).status, 'pass');
  assert.equal(classifyMigrationStatus({ code: 1, stdout: 'Following migrations have not yet been applied: secret-name' }).status, 'warn');
  assert.equal(classifyMigrationStatus({ code: 1, stdout: 'P3009 failed migrations' }).status, 'fail');
  const unavailable = classifyMigrationStatus({ code: 1, stderr: secrets.DATABASE_URL });
  assert.equal(unavailable.status, 'warn');
  assert.equal(JSON.stringify(unavailable).includes(secrets.DATABASE_URL), false);
});

test('strict mode treats warnings as failure without hiding the counts', () => {
  const report = { checks: [{ id: 'test', status: 'warn', message: 'pending' }] };
  assert.equal(summarize(report).ok, true);
  assert.equal(summarize(report, true).ok, false);
  assert.equal(summarize(report, true).counts.warn, 1);
});

test('doctor matches API-local env, ignores root Compose env and honors process overrides', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'workbench-doctor-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'apps/api'), { recursive: true });
  await writeFile(join(workspace, '.env'), 'DOCTOR_TEST_KEY=root\nDOCTOR_OTHER_KEY=retained\n');
  await writeFile(join(workspace, 'apps/api/.env'), 'DOCTOR_TEST_KEY="api local"\n');
  await writeFile(join(workspace, 'apps/api/.env.gateway'), 'DOCTOR_TEST_KEY=gateway\nDOCTOR_GATEWAY_KEY=present\n');
  assert.equal((await loadDoctorEnv(workspace, {})).DOCTOR_TEST_KEY, 'api local');
  assert.equal((await loadDoctorEnv(workspace, {})).DOCTOR_GATEWAY_KEY, 'present');
  const env = await loadDoctorEnv(workspace, { DOCTOR_TEST_KEY: 'process' });
  assert.equal(env.DOCTOR_TEST_KEY, 'process');
  assert.equal(env.DOCTOR_OTHER_KEY, undefined);
});

test('offline doctor makes no network, provider or migration command', async () => {
  const calls = [];
  const report = await collectDoctor({ offline: true, env: { ...secrets, npm_config_user_agent: 'pnpm/11.25.0' }, command: async (file, args) => { calls.push([file, args]); return { code: 0 }; } });
  assert.deepEqual(calls, [['docker', ['compose', 'version', '--short']]]);
  assert.equal(report.checks.some(check => check.id === 'database.migrations'), false);
  assert.equal(report.checks.find(check => check.id === 'runtime.pnpm').status, 'warn');
  for (const value of Object.values(secrets)) assert.equal(JSON.stringify(report).includes(value), false);
});

test('dev refuses occupied ports and leaves the existing listener alive', async t => {
  const server = net.createServer(socket => socket.end());
  await new Promise(resolveListen => server.listen({ port: 0, host: '::' }, resolveListen));
  t.after(() => new Promise(resolveClose => server.close(resolveClose)));
  const port = server.address().port;
  await assert.rejects(assertPortAvailable(port), /no process was terminated/);
  assert.equal(await portOpen('127.0.0.1', port), true);
});

test('supervisor IPC lock prevents two owners and can be reacquired after release', async () => {
  const scope = join(tmpdir(), `workbench-dev-${randomUUID()}`);
  const release = await acquireSupervisorLock(scope);
  try { await assert.rejects(acquireSupervisorLock(scope), /supervisor is already running/); }
  finally { await release(); }
  const nextRelease = await acquireSupervisorLock(scope);
  await nextRelease();
  await nextRelease();
});

test('invalid dev environment cannot become a port or command injection', () => {
  assert.deepEqual(parseDevSettings({}), { port: 3001, heapMb: 2048 });
  for (const API_PORT of ['NaN', '0', '65536', '3001; taskkill /F']) assert.throws(() => parseDevSettings({ API_PORT }));
  for (const API_DEV_HEAP_MB of ['0', '255', '65537', '512 --require evil']) assert.throws(() => parseDevSettings({ API_DEV_HEAP_MB }));
});
