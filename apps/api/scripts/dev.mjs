#!/usr/bin/env node
/** Bounded watch supervision. Never terminate a process merely because it owns a port. */
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { promisify, parseEnv } from 'node:util';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const apiDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function parseDevSettings(env = process.env) {
  const port = Number(env.API_PORT || 3001);
  const heapMb = Number(env.API_DEV_HEAP_MB || 2048);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('API_PORT must be between 1 and 65535.');
  if (!Number.isInteger(heapMb) || heapMb < 256 || heapMb > 65536) throw new Error('API_DEV_HEAP_MB must be between 256 and 65536.');
  return { port, heapMb };
}

export async function assertPortAvailable(port) {
  const server = net.createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(new Error(`API port ${port} is occupied or unavailable. Stop the intended service explicitly or choose API_PORT; no process was terminated.`)));
    server.listen({ port, host: '::', ipv6Only: false, exclusive: true }, () => server.close(resolveListen));
  });
}

export async function acquireSupervisorLock(directory = apiDirectory) {
  const workspaceKey = process.platform === 'win32' ? resolve(directory).toLowerCase() : resolve(directory);
  const digest = createHash('sha256').update(workspaceKey).digest('hex').slice(0, 24);
  // Kernel-owned IPC locks release automatically after a crash on Windows/Linux.
  // Other Unix systems use a socket file; never unlink an unknown owner's socket.
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\linkfox-api-${digest}`
    : process.platform === 'linux' ? `\0linkfox-api-${digest}` : join(tmpdir(), `linkfox-api-${digest}.sock`);
  const lock = net.createServer(socket => socket.destroy());
  await new Promise((resolveLock, rejectLock) => {
    lock.once('error', () => rejectLock(new Error('An API development supervisor is already running, or its IPC lock is unavailable.')));
    lock.listen(path, resolveLock);
  });
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await new Promise(resolveClose => lock.close(resolveClose));
  };
}

async function terminateOwnedTree(child, force = false) {
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') {
      // Only this supervisor's child PID and its descendants, never arbitrary port owners.
      await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true, timeout: 3_000 });
    } else { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM'); }
  } catch { /* Exited during shutdown. */ }
}

export async function supervise() {
  let localEnv = {};
  try { localEnv = parseEnv(await readFile(resolve(apiDirectory, '.env'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot read API environment configuration.'); }
  const { port, heapMb } = parseDevSettings({ ...localEnv, ...process.env });
  const release = await acquireSupervisorLock();
  let child;
  let restartTimer;
  let shutdownTimer;
  let shuttingDown = false;
  let restarts = 0;
  const cleanup = async code => { clearTimeout(restartTimer); clearTimeout(shutdownTimer); await release(); process.exitCode = code; };

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearTimeout(restartTimer);
    const owned = child;
    if (!owned) return cleanup(0);
    shutdownTimer = setTimeout(async () => { await terminateOwnedTree(owned, true); await cleanup(0); }, 10_000);
    await terminateOwnedTree(owned);
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  async function start() {
    if (shuttingDown) return;
    try { await assertPortAvailable(port); }
    catch (error) { console.error(`[dev] ${error.message}`); await cleanup(1); return; }
    const startedAt = Date.now();
    console.log(`[dev] API SWC watch; heap ${heapMb} MB; port ${port}.`);
    child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, require.resolve('@nestjs/cli/bin/nest.js'), 'start', '-b', 'swc', '--watch'], {
      cwd: apiDirectory,
      stdio: 'inherit',
      detached: process.platform !== 'win32',
      windowsHide: true,
      env: { ...localEnv, ...process.env, API_PORT: String(port) },
    });
    let handled = false;
    const handleExit = async () => {
      if (handled) return;
      handled = true;
      child = undefined;
      if (shuttingDown) return cleanup(0);
      if (Date.now() - startedAt >= 30_000) restarts = 0;
      restarts++;
      if (restarts > 8) { console.error('[dev] API repeatedly exited. Fix the startup error before retrying.'); return cleanup(1); }
      const delay = Math.min(restarts * 1_000, 5_000);
      console.warn(`[dev] API watch exited; retry ${restarts}/8 in ${delay} ms.`);
      restartTimer = setTimeout(start, delay);
    };
    child.once('exit', handleExit);
    child.once('error', handleExit);
  }
  await start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await supervise(); }
  catch (error) { console.error(`[dev] ${error.message}`); process.exitCode = 1; }
}
