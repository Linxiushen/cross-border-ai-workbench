import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const execute = promisify(execFile);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'workbench start '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const api = join(root, 'owned-api');
  const outside = join(root, 'other-checkout');
  await Promise.all([mkdir(join(api, 'scripts'), { recursive: true }), mkdir(join(outside, 'dist'), { recursive: true })]);
  const script = join(api, 'scripts', 'start.mjs');
  await copyFile(new URL('./start.mjs', import.meta.url), script);
  await writeFile(join(outside, 'dist', 'main.js'), 'process.stdout.write("UNRELATED_BUILD_EXECUTED");');
  return { root, api, outside, script };
}

test('API launcher resolves its own build and API working directory from an unrelated checkout', async t => {
  const { api, outside, script } = await fixture(t);
  await mkdir(join(api, 'dist'));
  await writeFile(join(api, 'dist', 'main.js'), 'process.stdout.write(JSON.stringify({cwd:process.cwd(),source:"owned-build"}));');
  const result = await execute(process.execPath, [script], { cwd: outside, timeout: 5_000, windowsHide: true });
  assert.deepEqual(JSON.parse(result.stdout), { cwd: resolve(api), source: 'owned-build' });
  assert.equal(result.stderr, '');
});

test('API launcher fails with an actionable message instead of executing a stale current-directory build', async t => {
  const { outside, script } = await fixture(t);
  await assert.rejects(execute(process.execPath, [script], { cwd: outside, timeout: 5_000, windowsHide: true }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, /API build is missing/);
    assert.match(error.stderr, /pnpm --filter @linkfox\/api build/);
    return true;
  });
});
