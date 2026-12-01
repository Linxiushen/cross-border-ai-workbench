import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeBundle, validateBudgets } from './check-bundle-budget.mjs';

const budgets = { defaults: { rawKb: 650, gzipKb: 200 }, routes: {} };
async function fixture(t, { app, build = { pages: {}, rootMainFiles: [] }, routes, assets = {} }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'linkfox-bundle-budget-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const files = { 'build-manifest.json': JSON.stringify(build), ...assets };
  if (app) files['app-build-manifest.json'] = JSON.stringify({ pages: app });
  if (routes) files['app-path-routes-manifest.json'] = JSON.stringify(routes);
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await fs.writeFile(path.join(directory, name), content);
  }
  return directory;
}

test('merges nested layouts/templates and shared runtime once, with canonical public routes', async (t) => {
  const assets = Object.fromEntries(['runtime', 'root', 'shell', 'template', 'page'].map((name, index) => [`${name}.js`, `${name}:${'x'.repeat(index * 10 + 30)}`]));
  const directory = await fixture(t, {
    assets, build: { pages: {}, rootMainFiles: ['runtime.js'] },
    app: {
      '/layout': ['runtime.js', 'root.js'],
      '/(app)/layout': ['root.js', 'shell.js'],
      '/(app)/settings/template': ['template.js', 'shell.js'],
      '/(app)/settings/profile/page': ['runtime.js', 'page.js', 'style.css'],
      '/(app)/loading': ['must-not-read.js'], '/api/status/route': ['must-not-read.js'],
      '/_not-found/page': ['must-not-read.js'], '/global-error': ['must-not-read.js'],
    },
    routes: { '/(app)/settings/profile/page': '/settings/profile' },
  });
  const report = await analyzeBundle(directory, budgets);
  assert.equal(report.routes.length, 1);
  const row = report.routes[0];
  assert.equal(row.route, '/settings/profile');
  assert.equal(row.jsCount, 5);
  assert.equal(row.rawBytes, Object.values(assets).reduce((sum, text) => sum + Buffer.byteLength(text), 0));
  assert.equal(row.gzipBytes, Object.values(assets).reduce((sum, text) => sum + gzipSync(text).length, 0));
  assert.equal(report.summary.uniqueChunks, 5);
});

test('unions parallel slots of one route and supports grouped route fallback', async (t) => {
  const directory = await fixture(t, {
    assets: { 'a.js': 'a', 'b.js': 'b' },
    app: { '/(app)/dashboard/page': ['a.js'], '/(app)/dashboard/@stats/page': ['a.js', 'b.js'] },
  });
  const report = await analyzeBundle(directory, budgets);
  assert.equal(report.routes.length, 1);
  assert.equal(report.routes[0].route, '/dashboard');
  assert.equal(report.routes[0].rawBytes, 2);
});

test('raw and gzip limits fail independently, and a route override is explicit', async (t) => {
  const directory = await fixture(t, { assets: { 'page.js': 'x'.repeat(1025) }, app: { '/page': ['page.js'] } });
  const raw = await analyzeBundle(directory, { defaults: { rawKb: 1, gzipKb: 1 }, routes: {} });
  assert.equal(raw.routes[0].rawOver, true);
  assert.equal(raw.routes[0].gzipOver, false);
  const gzip = await analyzeBundle(directory, { defaults: { rawKb: 10, gzipKb: 0.001 }, routes: {} });
  assert.equal(gzip.routes[0].rawOver, false);
  assert.equal(gzip.routes[0].gzipOver, true);
  const override = await analyzeBundle(directory, { defaults: { rawKb: 1, gzipKb: 0.001 }, routes: { '/': { rawKb: 2, gzipKb: 1 } } });
  assert.equal(override.summary.failures, 0);
});

test('Pages Router includes _app without mixing in App Router runtime or API handlers', async (t) => {
  const directory = await fixture(t, {
    assets: { 'common.js': 'abc', 'page.js': '12345' },
    build: { rootMainFiles: ['unrelated.js'], pages: { '/_app': ['common.js'], '/page': ['common.js', 'page.js'], '/_error': ['absent.js'], '/api/example': ['absent.js'] } },
  });
  const report = await analyzeBundle(directory, budgets);
  assert.equal(report.routes.length, 1);
  assert.equal(report.routes[0].rawBytes, 8);
});

test('missing JS, invalid configuration, malformed manifests and empty routes fail closed', async (t) => {
  const directory = await fixture(t, { app: { '/page': ['missing.js'] } });
  await assert.rejects(analyzeBundle(directory, budgets), /ENOENT/);
  assert.throws(() => validateBudgets({ defaults: { rawKb: -1, gzipKb: 200 }, routes: {} }), /positive/);
  const empty = await fixture(t, { app: { '/layout': [] } });
  await assert.rejects(analyzeBundle(empty, budgets), /No public page/);
  await fs.writeFile(path.join(empty, 'app-build-manifest.json'), '{bad JSON');
  await assert.rejects(analyzeBundle(empty, budgets), /Cannot read build input/);
});

test('CLI exits nonzero on regressions and emits a machine-readable report', async (t) => {
  const directory = await fixture(t, { assets: { 'page.js': 'x'.repeat(1025) }, app: { '/page': ['page.js'] } });
  const script = fileURLToPath(new URL('./check-bundle-budget.mjs', import.meta.url));
  const output = path.join(directory, 'budget-report.json');
  const args = [script, `--build-dir=${directory}`, '--raw-budget=1', '--budget=1', `--json=${output}`];
  const strict = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(strict.status, 1, strict.stderr);
  assert.equal(JSON.parse(await fs.readFile(output, 'utf8')).summary.failures, 1);
  const advisory = spawnSync(process.execPath, [...args, '--no-fail'], { encoding: 'utf8' });
  assert.equal(advisory.status, 0, advisory.stderr);
});
