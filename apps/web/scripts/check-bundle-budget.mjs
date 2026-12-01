#!/usr/bin/env node
/** Route-level initial JavaScript budget for a production Next build.
 * Counts shared chunks and every ancestor layout/template once per page.
 * gzip is the sum of individually compressed responses, not measured traffic.
 *
 * node scripts/check-bundle-budget.mjs --json=.next/bundle-budget.json
 * node scripts/check-bundle-budget.mjs --budget=200 --raw-budget=650 --no-fail
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultBuildDir = path.resolve(scriptDir, '../.next');
const defaultConfigPath = path.join(scriptDir, 'bundle-budgets.json');
const KiB = 1024;

function positive(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} must be a positive number`);
  return number;
}

async function readJson(file, optional = false) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(`Cannot read build input ${path.basename(file)}: ${error.message}`);
  }
}

export function validateBudgets(input) {
  if (!input || typeof input !== 'object' || !input.defaults || !input.routes || Array.isArray(input.routes)) throw new Error('Invalid bundle budget configuration');
  const normalize = (value, label) => ({
    rawKb: positive(value?.rawKb, `${label}.rawKb`),
    gzipKb: positive(value?.gzipKb, `${label}.gzipKb`),
  });
  return {
    defaults: normalize(input.defaults, 'defaults'),
    routes: Object.fromEntries(Object.entries(input.routes).map(([route, budget]) => [route, normalize(budget, route)])),
  };
}

function filesFor(value, label) {
  if (!Array.isArray(value) || value.some((file) => typeof file !== 'string')) throw new Error(`Invalid chunk list: ${label}`);
  return value;
}

function appRoute(entry) {
  return '/' + entry.split('/').filter(Boolean).slice(0, -1).filter((part) => !part.startsWith('@') && !/^\(.*\)$/.test(part)).join('/');
}

/** Exported for small isolated manifest fixtures; never imports application code. */
export async function analyzeBundle(buildDir, budgets) {
  budgets = validateBudgets(budgets);
  const [build, app, routeMap] = await Promise.all([
    readJson(path.join(buildDir, 'build-manifest.json'), true),
    readJson(path.join(buildDir, 'app-build-manifest.json'), true),
    readJson(path.join(buildDir, 'app-path-routes-manifest.json'), true),
  ]);
  if (!build && !app) throw new Error('No production build manifest found; build the web app first');
  if (build && (!build.pages || typeof build.pages !== 'object' || Array.isArray(build.pages))) throw new Error('Invalid build-manifest.json pages');
  if (app && (!app.pages || typeof app.pages !== 'object' || Array.isArray(app.pages))) throw new Error('Invalid app-build-manifest.json pages');
  if (routeMap && (typeof routeMap !== 'object' || Array.isArray(routeMap))) throw new Error('Invalid app route mapping');

  const routes = new Map();
  const add = (route, files) => {
    if (typeof route !== 'string' || !route.startsWith('/')) throw new Error('Invalid public route');
    const chunks = routes.get(route) ?? new Set();
    for (const file of files) if (file.endsWith('.js')) chunks.add(file);
    routes.set(route, chunks);
  };

  // Pages Router uses its own runtime. Do not attach App Router rootMainFiles.
  if (build) {
    const common = build.pages['/_app'] ? filesFor(build.pages['/_app'], '/_app') : [];
    for (const [route, files] of Object.entries(build.pages)) {
      if (['/_app', '/_document', '/_error', '/404', '/500'].includes(route) || route.startsWith('/api/')) continue;
      add(route, [...common, ...filesFor(files, route)]);
    }
  }

  if (app) {
    const shared = build?.rootMainFiles ? filesFor(build.rootMainFiles, 'rootMainFiles') : [];
    for (const [entry, files] of Object.entries(app.pages)) {
      // layout/loading/error/route handlers are dependencies, not public pages.
      if (!entry.endsWith('/page') || entry === '/_not-found/page') continue;
      const route = routeMap?.[entry] ?? appRoute(entry);
      const chunks = [...shared, ...filesFor(files, entry)];
      const segments = entry.split('/').filter(Boolean).slice(0, -1);
      for (let depth = 0; depth <= segments.length; depth++) {
        const prefix = '/' + segments.slice(0, depth).join('/');
        for (const kind of ['layout', 'template']) {
          const ancestor = `${prefix === '/' ? '' : prefix}/${kind}`;
          if (app.pages[ancestor]) chunks.push(...filesFor(app.pages[ancestor], ancestor));
        }
      }
      add(route, chunks);
    }
  }
  if (!routes.size) throw new Error('No public page routes found in build manifests');

  const assets = new Map();
  for (const chunks of routes.values()) {
    for (const file of chunks) {
      if (assets.has(file)) continue;
      const absolute = path.resolve(buildDir, file);
      const relative = path.relative(path.resolve(buildDir), absolute);
      if (relative.startsWith('..') || path.isAbsolute(relative) || file.includes('\\')) throw new Error(`Invalid chunk path: ${file}`);
      // Missing assets are a broken build, never a zero-byte passing result.
      const content = await fs.readFile(absolute);
      assets.set(file, { rawBytes: content.length, gzipBytes: gzipSync(content).length });
    }
  }
  const rows = [...routes].map(([route, files]) => {
    const budget = budgets.routes[route] ?? budgets.defaults;
    let rawBytes = 0;
    let gzipBytes = 0;
    for (const file of files) {
      const size = assets.get(file);
      rawBytes += size.rawBytes;
      gzipBytes += size.gzipBytes;
    }
    const rawLimit = budget.rawKb * KiB;
    const gzipLimit = budget.gzipKb * KiB;
    return {
      route, rawBytes, gzipBytes, jsCount: files.size,
      budget: { rawBytes: rawLimit, gzipBytes: gzipLimit },
      rawOver: rawBytes > rawLimit, gzipOver: gzipBytes > gzipLimit,
      over: rawBytes > rawLimit || gzipBytes > gzipLimit,
      files: [...files].sort(),
    };
  }).sort((a, b) => b.gzipBytes - a.gzipBytes || a.route.localeCompare(b.route));
  return {
    metric: 'Initial page JS: shared runtime + ancestor layouts/templates + page; unique chunks per route',
    gzip: 'Estimated sum of gzip(level 6) for individual JS responses; excludes CSS, images, polyfills and lazy chunks',
    budgets,
    routes: rows,
    summary: {
      totalRoutes: rows.length, failures: rows.filter((row) => row.over).length,
      uniqueChunks: assets.size,
      uniqueRawBytes: [...assets.values()].reduce((sum, size) => sum + size.rawBytes, 0),
      uniqueGzipBytes: [...assets.values()].reduce((sum, size) => sum + size.gzipBytes, 0),
    },
  };
}

export async function main(args = process.argv.slice(2)) {
  const flag = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const config = validateBudgets(await readJson(flag('config', defaultConfigPath)));
  const rawOverride = flag('raw-budget', process.env.BUDGET_RAW_KB);
  const gzipOverride = flag('budget', process.env.BUDGET_KB);
  if (rawOverride !== undefined || gzipOverride !== undefined) {
    if (rawOverride !== undefined) config.defaults.rawKb = positive(rawOverride, 'raw budget');
    if (gzipOverride !== undefined) config.defaults.gzipKb = positive(gzipOverride, 'gzip budget');
    // A CLI global override deliberately replaces the checked-in exceptions.
    config.routes = {};
  }
  if (process.env.BUDGET_OVERRIDES) config.routes = { ...config.routes, ...JSON.parse(process.env.BUDGET_OVERRIDES) };
  const report = await analyzeBundle(path.resolve(flag('build-dir', defaultBuildDir)), config);
  const top = Number(flag('top', '16'));
  if (!Number.isInteger(top) || top < 0) throw new Error('top must be a nonnegative integer');
  const rows = top ? report.routes.slice(0, top) : report.routes;
  const kb = (bytes) => `${(bytes / KiB).toFixed(1)} KiB`;
  console.table(rows.map((row) => ({
    route: row.route, raw: kb(row.rawBytes), 'raw limit': kb(row.budget.rawBytes),
    gzip: kb(row.gzipBytes), 'gzip limit': kb(row.budget.gzipBytes),
    chunks: row.jsCount, status: row.over ? 'FAIL' : 'OK',
  })));
  console.log(`${report.summary.totalRoutes} public pages; ${report.summary.failures} over budget; ${report.summary.uniqueChunks} unique JS chunks.`);
  console.log(report.gzip);
  for (const row of report.routes.filter((row) => row.over)) {
    console.error(`FAIL ${row.route}: raw ${kb(row.rawBytes)} / ${kb(row.budget.rawBytes)}, gzip ${kb(row.gzipBytes)} / ${kb(row.budget.gzipBytes)}`);
  }
  const output = flag('json');
  if (output) await fs.writeFile(output, JSON.stringify({ ...report, generatedAt: new Date().toISOString() }, null, 2) + '\n');
  return report.summary.failures && !args.includes('--no-fail') ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(`Bundle budget check failed: ${error.message}`);
    process.exitCode = 2;
  });
}
