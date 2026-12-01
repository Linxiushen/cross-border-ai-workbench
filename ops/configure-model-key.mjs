#!/usr/bin/env node
import { access, open, readFile } from 'node:fs/promises';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const result = (ok, status, path, message) => ({ ok, status, path, message });
const validKey = value => typeof value === 'string' && value.length >= 16;

export async function loadModelKeyEnv(workspace = root, overrides = process.env) {
  let env = {};
  // ConfigModule uses the first file with a value. Process variables win.
  for (const relative of ['apps/api/.env.gateway', 'apps/api/.env']) {
    try { env = { ...env, ...parseEnv(await readFile(resolve(workspace, relative), 'utf8')) }; }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Unable to read API environment files.'); }
  }
  return { ...env, ...overrides };
}

/** Read only. Raw database errors, URLs, keys and ciphertext never leave this helper. */
export async function readEncryptedCredentialState(workspace, env) {
  if (!env.DATABASE_URL) throw new Error('Database configuration is missing.');
  let prisma;
  try {
    const require = createRequire(resolve(workspace, 'apps/api/package.json'));
    const { PrismaClient } = require('@prisma/client');
    prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } }, log: [] });
    const [gateway, mcp, http, byokCount] = await Promise.all([
      prisma.tenantModelConnection.findMany({ where: { encryptedApiKey: { not: null } }, select: { encryptedApiKey: true } }),
      prisma.mcpServerConnection.findMany({ where: { authHeader: { startsWith: 'mcp:v1:' } }, select: { authHeader: true } }),
      prisma.customMcpTool.findMany({ where: { authHeader: { startsWith: 'http:v1:' } }, select: { authHeader: true } }),
      prisma.tenantLlmKey.count(),
    ]);
    return { ciphertexts: [...gateway.map(row => row.encryptedApiKey), ...mcp.map(row => row.authHeader.slice('mcp:v1:'.length)), ...http.map(row => row.authHeader.slice('http:v1:'.length))], byokCount };
  } catch {
    throw new Error('Unable to verify stored encrypted credentials. Check the database connection, generated Prisma client and schema. Nothing was written.');
  } finally { await prisma?.$disconnect().catch(() => {}); }
}

function verifiesCiphertexts(raw, ciphertexts) {
  const key = /^[a-f\d]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : createHash('sha256').update(raw).digest();
  try {
    for (const ciphertext of ciphertexts) {
      const value = Buffer.from(ciphertext, 'base64');
      if (value.length < 29) return false;
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      decipher.update(value.subarray(28));
      decipher.final();
    }
    return true;
  } catch { return false; }
}

export async function configureModelKey({ workspace = root, overrides = process.env, checkOnly = false, readState = readEncryptedCredentialState } = {}) {
  const path = resolve(workspace, 'apps/api/.env.gateway');
  let env;
  try { env = await loadModelKeyEnv(workspace, overrides); }
  catch { return result(false, 'configuration-unreadable', path, 'Unable to read environment configuration. Nothing was written.'); }
  const selected = env.MODEL_GATEWAY_MASTER_KEY || env.BYOK_MASTER_KEY;
  if (selected && !validKey(selected)) return result(false, 'invalid-key', path, 'An existing master key is invalid. Restore a valid original key; it was not replaced.');
  let state;
  try { state = await readState(workspace, env); }
  catch { return result(false, 'database-unverified', path, 'Unable to verify existing encrypted credentials. Check database configuration and schema. Nothing was written.'); }
  if (selected) {
    if (!verifiesCiphertexts(selected, state.ciphertexts)) return result(false, 'original-key-required', path, 'Stored credentials cannot be decrypted with the configured key. Restore the original master key; nothing was replaced.');
    return result(true, 'already-configured', path, 'A stable model master key is configured. Existing encrypted gateway and MCP credentials are compatible. Nothing was changed.');
  }
  if (state.ciphertexts.length || state.byokCount) return result(false, 'original-key-required', path, 'Encrypted credentials already exist but their original master key is unavailable. Restore it from the deployment secret store or backup; no new key was generated.');
  if (checkOnly) return result(false, 'missing-key', path, 'No model master key is configured. Run node ops/configure-model-key.mjs to create one after the database check.');
  try {
    await access(path);
    return result(false, 'existing-file', path, 'The local gateway environment file already exists without a usable key. Review it manually; it was not overwritten.');
  } catch (error) {
    if (error.code !== 'ENOENT') return result(false, 'configuration-unreadable', path, 'Unable to access the local gateway environment file. Nothing was written.');
  }
  let file;
  try {
    // Exclusive creation prevents both accidental replacement and concurrent rotation.
    file = await open(path, 'wx', 0o600);
    await file.writeFile('# Local model gateway encryption key. Keep this file private and backed up.\nMODEL_GATEWAY_MASTER_KEY=' + randomBytes(32).toString('hex') + '\n', 'utf8');
    await file.sync();
    return result(true, 'created', path, 'Created a stable model gateway master key. Back up this private file. Restart the API through its normal workflow to load it; this command did not restart any service.');
  } catch (error) {
    return result(false, error.code === 'EEXIST' ? 'existing-file' : 'write-failed', path, 'The key file was not replaced. Check file state and permissions before retrying.');
  } finally { await file?.close().catch(() => {}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--check', '--help'].includes(arg))) {
    process.stderr.write('Usage: node ops/configure-model-key.mjs [--check]\n');
    process.exitCode = 2;
  } else if (args.includes('--help')) {
    process.stdout.write('Usage: node ops/configure-model-key.mjs [--check]\nChecks encrypted credential compatibility; creates apps/api/.env.gateway exclusively when no original key or encrypted records exist. Never prints keys, writes the database or restarts services.\n');
  } else {
    const report = await configureModelKey({ checkOnly: args.includes('--check') });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (!report.ok) process.exitCode = 1;
  }
}
