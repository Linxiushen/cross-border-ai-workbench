const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { HarnessBudget, runAgentLoop, runToolBatch, observeHarness } = require('@neptune-ai/agent-harness');

test('a standalone consumer runs two model decisions and a read-only inventory tool', async () => {
  const budget = new HarnessBudget({ modelCalls: 2, delegations: 0 });
  const events = [];
  let stock;
  const result = await runAgentLoop({
    maxSteps: 3,
    onEvent: observeHarness((event) => events.push(event.type)),
    step: async (index) => {
      assert.ok(budget.tryConsume('modelCalls'));
      if (index === 0) return { kind: 'tools', execute: async () => {
        const rows = await runToolBatch([{ id: 'stock-1' }], 'sequential', undefined, async () => 37);
        stock = rows[0];
      } };
      return { kind: 'finish', value: stock };
    },
  });
  assert.deepEqual(result, { kind: 'finished', value: 37 });
  assert.equal(events.filter((type) => type === 'run_finished').length, 1);
  assert.ok(events.includes('tools_finished'));
  assert.deepEqual(budget.remaining(), { modelCalls: 0, delegations: 0 });
  assert.equal(budget.tryConsume('modelCalls'), false);
});

test('a parent and its child agents share a finite budget', async () => {
  const budget = new HarnessBudget({ modelCalls: 1, delegations: 2 });
  const reservations = await Promise.all([0, 1, 2].map(async () => budget.tryConsume('modelCalls')));
  assert.deepEqual(reservations, [true, false, false]);
  assert.throws(() => new HarnessBudget({ modelCalls: Infinity, delegations: 1 }), RangeError);
});

test('the README inventory example works through the ESM public entry point', () => {
  const documentation = readFileSync(join(__dirname, 'README.md'), 'utf8');
  const example = documentation.match(/```js\r?\n([\s\S]+?)\r?\n```/);
  assert.ok(example);
  const run = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: __dirname, input: example[1], encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '当前可售库存为 37 件。');
});
