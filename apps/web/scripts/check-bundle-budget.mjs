#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * check-bundle-budget.mjs
 *
 * 在 CI 里运行：解析 `next build` 后产物 (.next/build-manifest.json + .next/app-build-manifest.json)
 * 计算每条路由 First-Load JS 大小，若任何一条超过预算 → 进程退出码 1。
 *
 * Defaults:
 *   - Per-route limit: 250 KB (raw, post-build JS bytes)
 *   - Override via env BUDGET_KB or CLI --budget=300
 *   - Per-route override via env BUDGET_OVERRIDES='{"/admin/slo": 320}'
 *
 * Run:
 *   node scripts/check-bundle-budget.mjs
 *   node scripts/check-bundle-budget.mjs --budget=300 --json=report.json --no-fail
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const nextDir = path.join(webRoot, '.next');

// ─── CLI parsing ─────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const m = args.find((a) => a.startsWith(`--${name}=`));
  return m ? m.slice(name.length + 3) : fallback;
};
const hasFlag = (name) => args.includes(`--${name}`);

const BUDGET_KB = Number(flag('budget', process.env.BUDGET_KB ?? '250'));
const BUDGET_BYTES = BUDGET_KB * 1024;
const OVERRIDES = (() => {
  try {
    return JSON.parse(process.env.BUDGET_OVERRIDES ?? '{}');
  } catch {
    return {};
  }
})();
const REPORT_PATH = flag('json', null);
const DO_FAIL = !hasFlag('no-fail');
const SHOW_TOP = Number(flag('top', '0')); // 0 = print everything

// ─── small utils ─────────────────────────────────────────────────────
const fmtKb = (bytes) => (bytes / 1024).toFixed(1) + ' kB';
const color = (s, code) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = (s) => color(s, 31);
const green = (s) => color(s, 32);
const yellow = (s) => color(s, 33);
const dim = (s) => color(s, 90);

async function readJson(p) {
  try {
    return JSON.parse(await fs.readFile(p, 'utf8'));
  } catch (err) {
    return null;
  }
}

async function statSize(rel) {
  try {
    const s = await fs.stat(path.join(nextDir, rel));
    return s.size;
  } catch {
    return 0;
  }
}

// ─── main ────────────────────────────────────────────────────────────
async function main() {
  console.log(dim('• check-bundle-budget'));
  console.log(dim(`  budget: ${BUDGET_KB} kB per route (overrides: ${Object.keys(OVERRIDES).length})`));

  const buildManifest = await readJson(path.join(nextDir, 'build-manifest.json'));
  const appManifest = await readJson(path.join(nextDir, 'app-build-manifest.json'));

  if (!buildManifest && !appManifest) {
    console.error(red('✗ no .next/build-manifest.json or app-build-manifest.json found'));
    console.error(red('  run `pnpm --filter @linkfox/web build` first'));
    process.exit(DO_FAIL ? 2 : 0);
  }

  // 路由 → chunk 文件列表
  const routes = new Map();

  if (buildManifest?.pages) {
    for (const [route, files] of Object.entries(buildManifest.pages)) {
      routes.set(route, new Set(files));
    }
  }
  if (appManifest?.pages) {
    for (const [route, files] of Object.entries(appManifest.pages)) {
      const existing = routes.get(route) ?? new Set();
      for (const f of files) existing.add(f);
      routes.set(route, existing);
    }
  }

  // 全局共享 chunks（每个页面都会加载）
  const globalChunks = new Set([
    ...(buildManifest?.rootMainFiles ?? []),
    ...(buildManifest?.devFiles ?? []),
  ]);

  // ─── 计算每路由大小 ──
  const rows = [];
  for (const [route, files] of routes.entries()) {
    if (route === '/_app' || route === '/_error' || route === '/_document') continue;
    const allFiles = new Set([...files, ...globalChunks]);
    let total = 0;
    let jsCount = 0;
    for (const f of allFiles) {
      if (!f.endsWith('.js')) continue;
      jsCount += 1;
      total += await statSize(f);
    }
    const budget = OVERRIDES[route] ? OVERRIDES[route] * 1024 : BUDGET_BYTES;
    rows.push({
      route,
      bytes: total,
      kb: total / 1024,
      jsCount,
      budget,
      pct: budget > 0 ? total / budget : 0,
      over: total > budget,
    });
  }

  rows.sort((a, b) => b.bytes - a.bytes);

  // ─── 输出表格 ──
  const display = SHOW_TOP > 0 ? rows.slice(0, SHOW_TOP) : rows;
  const tableData = display.map((r) => ({
    route: r.route.length > 50 ? r.route.slice(0, 47) + '...' : r.route,
    'first-load': fmtKb(r.bytes),
    budget: fmtKb(r.budget),
    used: (r.pct * 100).toFixed(0) + '%',
    chunks: r.jsCount,
    status: r.over ? red('FAIL') : r.pct > 0.85 ? yellow('WARN') : green('OK'),
  }));

  console.log('');
  if (tableData.length === 0) {
    console.log(yellow('⚠ no routes found in build manifests'));
  } else {
    console.table(tableData);
  }

  // ─── 汇总 ──
  const overs = rows.filter((r) => r.over);
  const warns = rows.filter((r) => !r.over && r.pct > 0.85);
  const totalBytes = rows.reduce((s, r) => s + r.bytes, 0);

  console.log('');
  console.log(dim('─'.repeat(60)));
  console.log(`Routes total: ${rows.length}    Sum bytes: ${fmtKb(totalBytes)}`);
  console.log(
    `${green('OK')}: ${rows.length - overs.length - warns.length}    ` +
      `${yellow('WARN')}: ${warns.length}    ` +
      `${red('FAIL')}: ${overs.length}`,
  );

  if (REPORT_PATH) {
    const out = {
      budgetKb: BUDGET_KB,
      overrides: OVERRIDES,
      routes: rows,
      summary: {
        totalRoutes: rows.length,
        totalBytes,
        passed: rows.length - overs.length - warns.length,
        warnings: warns.length,
        failures: overs.length,
      },
      generatedAt: new Date().toISOString(),
    };
    await fs.writeFile(REPORT_PATH, JSON.stringify(out, null, 2), 'utf8');
    console.log(dim(`  → wrote ${REPORT_PATH}`));
  }

  if (overs.length > 0) {
    console.log('');
    console.log(red(`✗ ${overs.length} route(s) exceed the ${BUDGET_KB} kB First-Load budget:`));
    for (const r of overs) {
      console.log(
        red(`  • ${r.route}: ${fmtKb(r.bytes)} > ${fmtKb(r.budget)} (${(r.pct * 100).toFixed(0)}%)`),
      );
    }
    if (DO_FAIL) {
      process.exit(1);
    }
  } else {
    console.log(green(`✓ all routes under ${BUDGET_KB} kB budget`));
  }
}

main().catch((err) => {
  console.error(red('✗ bundle-budget script crashed:'));
  console.error(err);
  process.exit(DO_FAIL ? 2 : 0);
});
