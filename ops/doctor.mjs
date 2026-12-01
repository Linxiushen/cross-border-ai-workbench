#!/usr/bin/env node
import { readFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import { probeHealth } from './http-healthcheck.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const required = ['DATABASE_URL', 'JWT_SECRET', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'];
const optionalSecrets = ['BYOK_MASTER_KEY', 'MODEL_GATEWAY_MASTER_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DASHSCOPE_API_KEY'];
const check = (id, status, message) => ({ id, status, message });

export async function loadDoctorEnv(workspace = root, overrides = process.env) {
  let env = {};
  // Match the API start scripts. Root .env may be an unrelated Compose profile.
  for (const relative of ['apps/api/.env.gateway', 'apps/api/.env']) {
    try { env = { ...env, ...parseEnv(await readFile(resolve(workspace, relative), 'utf8')) }; }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Unable to parse environment configuration.'); }
  }
  return { ...env, ...overrides };
}

export function configurationChecks(env) {
  const checks = required.map(key => check(`env.${key}`, env[key]?.trim() ? 'pass' : 'fail', env[key]?.trim() ? 'present' : 'missing'));
  for (const key of optionalSecrets) checks.push(check(`env.${key}`, 'info', env[key]?.trim() ? 'present' : 'missing'));
  if (env.JWT_SECRET && (env.JWT_SECRET.length < 16 || /^(change_me|__REPLACE__)/i.test(env.JWT_SECRET))) {
    checks.push(check('security.jwt', 'fail', 'Replace the placeholder with a random secret of at least 16 characters.'));
  }
  if (env.NODE_ENV === 'production' && (!env.BYOK_MASTER_KEY || env.BYOK_MASTER_KEY.length < 16)) {
    checks.push(check('security.byok', 'fail', 'Production requires a stable BYOK_MASTER_KEY.'));
  }
  if (!(env.MODEL_GATEWAY_MASTER_KEY || env.BYOK_MASTER_KEY)) {
    checks.push(check('gateway.credentials', 'warn', 'Model credential storage needs a stable master key before saving a connection.'));
  }
  for (const key of ['DATABASE_URL', 'S3_ENDPOINT']) {
    if (!env[key]) continue;
    try {
      const url = new URL(env[key]);
      const valid = key === 'DATABASE_URL' ? ['postgres:', 'postgresql:'].includes(url.protocol) : ['http:', 'https:'].includes(url.protocol);
      if (!valid) throw new Error();
    } catch { checks.push(check(`format.${key}`, 'fail', 'Invalid URL or unsupported protocol.')); }
  }
  for (const key of ['API_PORT', 'WEB_PORT']) {
    if (env[key] && (!/^\d+$/.test(env[key]) || Number(env[key]) < 1 || Number(env[key]) > 65535)) {
      checks.push(check(`format.${key}`, 'fail', 'Expected a port between 1 and 65535.'));
    }
  }
  const runtime = env.AGENT_RUNTIME || 'mock';
  checks.push(check('agent.runtime', 'info', runtime === 'mock' ? 'Mock runtime selected; real providers are not tested.' : 'Real runtime selected; provider billing and generation are not tested.'));
  return checks;
}

export function classifyMigrationStatus(result) {
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (result.code === 0 && /up to date/i.test(output)) return check('database.migrations', 'pass', 'Migration history is up to date. Schema drift is not checked.');
  if (/failed migration|failed migrations|P3009|P3018/i.test(output)) return check('database.migrations', 'fail', 'A migration failed. Restore or resolve it manually before deploying.');
  if (/not yet been applied|not been applied|following migrations have not|have diverged|no migration found|not managed by prisma migrate/i.test(output)) {
    return check('database.migrations', 'warn', 'Pending or unbaselined migration history. Review backups and baseline before applying migrations; doctor makes no changes.');
  }
  return check('database.migrations', 'warn', 'Migration status could not be verified. Check database access and Prisma setup; diagnostic output is withheld.');
}

export async function runCommand(file, args, options = {}) {
  try {
    const result = await execFileAsync(file, args, { cwd: root, windowsHide: true, timeout: 12_000, maxBuffer: 256 * 1024, ...options });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) { return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout || '', stderr: error.stderr || '' }; }
}

async function exists(path) {
  try { await access(path, constants.R_OK); return true; } catch { return false; }
}

export function portOpen(host, port, timeout = 1_000) {
  return new Promise(resolveResult => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = ok => { if (!settled) { settled = true; socket.destroy(); resolveResult(ok); } };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

export async function collectDoctor({ offline = false, env, workspace = root, command = runCommand } = {}) {
  env ||= await loadDoctorEnv(workspace);
  const checks = configurationChecks(env);
  const [major, minor] = process.versions.node.split('.').map(Number);
  checks.unshift(check('runtime.node', major > 22 || major === 22 && minor >= 12 ? 'pass' : 'fail', `Node ${process.versions.node}; minimum 22.12.0.`));
  const pkg = JSON.parse(await readFile(resolve(workspace, 'package.json'), 'utf8'));
  const pinned = pkg.packageManager?.split('@').at(-1);
  const invoked = /^pnpm\/(\S+)/.exec(env.npm_config_user_agent || '')?.[1];
  checks.push(check('runtime.pnpm', invoked && invoked !== pinned ? 'warn' : 'info', invoked ? invoked === pinned ? `Pinned pnpm ${pinned} is active.` : `Active pnpm ${invoked} differs from pinned ${pinned}; dependency overrides may be ignored. Use Corepack.` : `Use Corepack with pinned pnpm ${pinned}; invoke pnpm run doctor to verify the active version.`));
  for (const [id, relative] of [['dependencies.api', 'apps/api/node_modules/@nestjs/core/package.json'], ['dependencies.web', 'apps/web/node_modules/next/package.json'], ['dependencies.prisma', 'apps/api/node_modules/@prisma/client/package.json']]) {
    checks.push(check(id, await exists(resolve(workspace, relative)) ? 'pass' : 'fail', await exists(resolve(workspace, relative)) ? 'installed' : 'missing; run the pinned package manager install first.'));
  }
  checks.push(check('build.api', await exists(resolve(workspace, 'apps/api/dist/main.js')) ? 'pass' : 'warn', await exists(resolve(workspace, 'apps/api/dist/main.js')) ? 'Canonical dist/main.js is present; freshness is not checked.' : 'Canonical API build is absent; run the API build before production start.'));
  const docker = await command('docker', ['compose', 'version', '--short']);
  checks.push(check('tools.compose', docker.code === 0 ? 'pass' : 'warn', docker.code === 0 ? 'Docker Compose is installed; engine reachability is not checked.' : 'Docker Compose unavailable; use managed or manually provisioned dependencies.'));
  if (offline) {
    checks.push(check('network', 'info', 'Offline: TCP, HTTP and database probes skipped. No provider requests were made.'));
    return { checks, mode: 'offline' };
  }
  const apiPort = Number(env.API_PORT || 3001);
  const webPort = Number(env.WEB_PORT || 3000);
  if (Number.isInteger(apiPort) && apiPort > 0 && apiPort <= 65535) {
    const results = await Promise.all([probeHealth(`http://127.0.0.1:${apiPort}/api/v1/health/live`, 'live'), probeHealth(`http://127.0.0.1:${apiPort}/api/v1/health/ready`, 'ready')]);
    checks.push(check('service.api.live', results[0].ok ? 'pass' : 'fail', results[0].ok ? 'API is live.' : 'API unavailable or liveness response invalid.'));
    checks.push(check('service.api.ready', results[1].ok ? 'pass' : 'fail', results[1].ok ? 'Database and object storage are ready.' : 'API or dependencies not ready. HTTP 200 alone is insufficient.'));
  }
  if (Number.isInteger(webPort) && webPort > 0 && webPort <= 65535) {
    const result = await probeHealth(`http://127.0.0.1:${webPort}/login`, 'http');
    checks.push(check('service.web', result.ok ? 'pass' : 'fail', result.ok ? 'Login page reachable.' : 'Web app login page unavailable.'));
  }
  for (const [key, label, fallback] of [['DATABASE_URL', 'service.postgres.tcp', 5432], ['S3_ENDPOINT', 'service.storage.tcp', 9000], ['REDIS_URL', 'service.redis.tcp', 6379]]) {
    if (!env[key]) continue;
    try {
      const url = new URL(env[key]);
      const port = Number(url.port || (key === 'S3_ENDPOINT' ? url.protocol === 'https:' ? 443 : 80 : fallback));
      const open = await portOpen(url.hostname.replace(/^\[|\]$/g, ''), port);
      checks.push(check(label, open ? 'pass' : key === 'REDIS_URL' ? 'warn' : 'fail', open ? 'TCP connection accepted; authentication not checked.' : 'TCP endpoint unavailable.'));
    } catch { /* URL validation is reported above. */ }
  }
  if (env.DATABASE_URL) {
    try {
      const prisma = require.resolve('prisma/build/index.js', { paths: [resolve(workspace, 'apps/api')] });
      const result = await command(process.execPath, [prisma, 'migrate', 'status', '--schema', 'prisma/schema.prisma'], { cwd: resolve(workspace, 'apps/api'), env: { ...process.env, ...env } });
      checks.push(classifyMigrationStatus(result));
    } catch { checks.push(check('database.migrations', 'warn', 'Prisma CLI unavailable; migration history not checked.')); }
  }
  checks.push(check('provider.validation', 'info', 'No model generation, tool execution, schema writes or paid provider probes were performed.'));
  return { checks, mode: 'readonly' };
}

export function summarize(report, strict = false) {
  const counts = { pass: 0, warn: 0, fail: 0, info: 0 };
  for (const item of report.checks) counts[item.status]++;
  return { ...report, counts, ok: counts.fail === 0 && (!strict || counts.warn === 0) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    process.stdout.write('Usage: pnpm run doctor [--json] [--offline] [--strict]\nRead-only checks. Never applies migrations or invokes a model.\n');
  } else if (args.some(arg => !['--json', '--offline', '--strict'].includes(arg))) {
    process.stderr.write('Unknown doctor option. Use --help.\n'); process.exitCode = 1;
  } else {
    try {
      const report = summarize(await collectDoctor({ offline: args.includes('--offline') }), args.includes('--strict'));
      process.stdout.write(args.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : `${report.checks.map(item => `[${item.status.toUpperCase()}] ${item.id}: ${item.message}`).join('\n')}\n\n${report.counts.pass} passed, ${report.counts.warn} warnings, ${report.counts.fail} failed.\n`);
      process.exitCode = report.ok ? 0 : 1;
    } catch { process.stderr.write('Doctor could not read local configuration. Raw details withheld to protect secrets.\n'); process.exitCode = 1; }
  }
}
