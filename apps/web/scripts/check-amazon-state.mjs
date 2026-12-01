import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function compile(relativePath) {
  return ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
}

function loadAmazonApi(request) {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/api-ext.ts'), {
    module,
    exports: module.exports,
    require: (name) => {
      assert.equal(name, './api');
      return { request };
    },
  });
  return module.exports.amazonApi;
}

test('Amazon account reads forward their cancellation signal', async () => {
  const calls = [];
  const amazonApi = loadAmazonApi((path, init = {}) => {
    calls.push({ path, init });
    return Promise.resolve([]);
  });
  const signal = new AbortController().signal;

  await amazonApi.listAccounts(signal);
  await amazonApi.listOrders('account-a', 100, undefined, signal);
  await amazonApi.ordersSummary('account-a', 60, signal);
  await amazonApi.listInventory('account-a', signal);
  await amazonApi.stockRisk('account-a', signal);
  await amazonApi.listCampaigns('account-a', signal);
  await amazonApi.adsSummary('account-a', signal);
  await amazonApi.listReports('account-a', signal);

  assert.equal(calls.length, 8);
  for (const call of calls) assert.equal(call.init.signal, signal, call.path);
});

test('Amazon account mutations forward their cancellation signal', async () => {
  const calls = [];
  const amazonApi = loadAmazonApi((path, init = {}) => {
    calls.push({ path, init });
    return Promise.resolve({});
  });
  const signal = new AbortController().signal;

  await amazonApi.syncOrders('account-a', 30, signal);
  await amazonApi.syncInventory('account-a', signal);
  await amazonApi.syncAds('account-a', signal);
  await amazonApi.pauseCampaign('account-a', 'campaign-a', signal);
  await amazonApi.requestReport('account-a', 'GET_SALES_AND_TRAFFIC_REPORT', undefined, undefined, signal);

  assert.equal(calls.length, 5);
  for (const call of calls) assert.equal(call.init.signal, signal, call.path);
});

test('Amazon tabs remount by account and fence account-scoped work', () => {
  const source = readFileSync(new URL('../app/(app)/amazon/page.tsx', import.meta.url), 'utf8');
  const keyedTabs = [
    '<OverviewTab key={`overview:${active.id}`} account={active} />',
    '<OrdersTab key={`orders:${active.id}`} accountId={active.id} />',
    '<InventoryTab key={`inventory:${active.id}`} accountId={active.id} />',
    '<AdsTab key={`ads:${active.id}`} accountId={active.id} />',
    '<ReportsTab key={`reports:${active.id}`} accountId={active.id} />',
  ];
  for (const keyedTab of keyedTabs) assert.equal(source.includes(keyedTab), true, keyedTab);

  const componentStarts = [
    ['OverviewTab', 'function OverviewTab', '// ---------------- KPI helpers'],
    ['OrdersTab', 'function OrdersTab', 'function InventoryTab'],
    ['InventoryTab', 'function InventoryTab', 'function AdsTab'],
    ['AdsTab', 'function AdsTab', 'function ReportsTab'],
    ['ReportsTab', 'function ReportsTab', 'function ScheduleExportModal'],
  ];
  for (const [name, startMarker, endMarker] of componentStarts) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.notEqual(start, -1, `${name} start`);
    assert.notEqual(end, -1, `${name} end`);
    const section = source.slice(start, end);
    assert.match(section, /createLatestRequestGuard\(\)/, `${name} latest guard`);
    assert.match(section, /ticket\.signal/, `${name} abort signal`);
    assert.match(section, /\.current\.cancel\(\)/, `${name} cleanup`);
    assert.match(section, /guard\.isCurrent\(ticket\)/, `${name} stale-result fence`);
  }
});
