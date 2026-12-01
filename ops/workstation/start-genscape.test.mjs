import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('./start-genscape.ps1', import.meta.url));
const windows = { skip: process.platform !== 'win32', timeout: 45_000 };
const dummyRunner = `
  import http from 'node:http';
  import { existsSync, writeFileSync } from 'node:fs';
  const mode = process.env.FIXTURE_MODE;
  process.on('exit', () => writeFileSync('fixture-exited', 'yes'));
  writeFileSync('fixture-pid', String(process.pid));
  if (mode === 'exit') process.exit(17);
  let probes = 0;
  http.createServer((req, res) => {
    if (req.url !== '/api/health/live') { res.writeHead(503).end(); return; }
    writeFileSync('fixture-probes', String(++probes));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ code: 0, data: { status: mode === 'live' && probes >= 2 ? 'live' : 'starting' } }));
  }).listen(Number(process.env.PORT), '127.0.0.1');
  setInterval(() => { if (existsSync('fixture-stop')) process.exit(0); }, 50);
  setTimeout(() => process.exit(1), 35_000);
`;

async function listen() {
  const server = http.createServer((_req, res) => res.end('existing'));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

async function prepare(t, mode, port) {
  if (!port) {
    const reservation = await listen();
    port = reservation.address().port;
    await new Promise((done) => reservation.close(done));
  }
  const root = await mkdtemp(join(tmpdir(), 'genscape-launch-test-'));
  const web = join(root, 'web');
  t.after(async () => {
    await writeFile(join(web, 'fixture-stop'), '');
    const started = await readFile(join(web, 'fixture-pid')).catch(() => null);
    if (started) {
      let exited = false;
      for (let attempt = 0; !exited && attempt < 80; attempt++) {
        exited = Boolean(await readFile(join(web, 'fixture-exited')).catch(() => null));
        if (!exited) await delay(50);
      }
      assert.ok(exited, 'the owned test process did not stop');
    }
    assert.equal(dirname(root), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await mkdir(join(web, 'scripts'), { recursive: true });
  await mkdir(join(web, 'node_modules/next/dist/bin'), { recursive: true });
  await writeFile(join(web, 'node_modules/next/dist/bin/next'), '');
  await writeFile(join(web, 'scripts/run-app.mjs'), dummyRunner);
  await writeFile(join(web, '.env.local'), `PORT=${port}\nFIXTURE_MODE=${mode}\n`);
  return {
    port, web,
    async start(timeout) {
      const output = join(root, 'launcher-result');
      // The launcher deliberately leaves its child alive. Do not wait on pipes that child can inherit on Windows.
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `
        try {
          $result = & $env:GENSCAPE_TEST_SCRIPT -SourcePath $env:GENSCAPE_TEST_ROOT -StartupTimeoutSeconds $env:GENSCAPE_TEST_TIMEOUT -WarningAction SilentlyContinue
          [IO.File]::WriteAllText($env:GENSCAPE_TEST_OUTPUT, ($result | ConvertTo-Json -Compress))
        } catch { [IO.File]::WriteAllText($env:GENSCAPE_TEST_OUTPUT, $_.Exception.Message); exit 1 }
      `], {
        env: { ...process.env, GENSCAPE_TEST_SCRIPT: launcher, GENSCAPE_TEST_ROOT: root, GENSCAPE_TEST_TIMEOUT: String(timeout), GENSCAPE_TEST_OUTPUT: output },
        windowsHide: true, stdio: 'ignore', timeout: 30_000,
      });
      const [code] = await once(child, 'exit');
      const result = await readFile(output, 'utf8');
      if (code !== 0) throw new Error(result);
      return JSON.parse(result);
    },
  };
}

test('startup waits for the actual live contract even if installation readiness is unavailable', windows, async (t) => {
  const fixture = await prepare(t, 'live');
  const result = await fixture.start(12);
  assert.equal(result.Status, 'live');
  assert.equal(result.Url, `http://localhost:${fixture.port}/canvas`);
  assert.ok(Number(await readFile(join(fixture.web, 'fixture-probes'), 'utf8')) >= 2);
});

test('a wait timeout returns the running PID and logs; the child continues serving', windows, async (t) => {
  const fixture = await prepare(t, 'pending');
  const result = await fixture.start(2);
  assert.equal(result.Status, 'starting');
  assert.equal(result.Url, null);
  assert.equal(result.ProcessId, Number(await readFile(join(fixture.web, 'fixture-pid'), 'utf8')));
  assert.match(result.Stderr, /stderr\.log$/);
  const health = await fetch(result.HealthUrl, { signal: AbortSignal.timeout(2000) });
  assert.equal((await health.json()).data.status, 'starting');
});

test('an early launcher exit is reported with its log files', windows, async (t) => {
  const fixture = await prepare(t, 'exit');
  await assert.rejects(fixture.start(10), (error) => {
    assert.match(error.message, /exited before startup completed/);
    assert.match(error.message, /\.stdout\.log/);
    return true;
  });
});

test('an existing listener is left untouched', windows, async (t) => {
  const server = await listen();
  t.after(() => new Promise((done) => server.close(done)));
  const fixture = await prepare(t, 'exit', server.address().port);
  await assert.rejects(fixture.start(2), /occupied/);
  assert.equal(await (await fetch(`http://127.0.0.1:${fixture.port}/`)).text(), 'existing');
  await assert.rejects(readFile(join(fixture.web, 'fixture-pid')), { code: 'ENOENT' });
});
