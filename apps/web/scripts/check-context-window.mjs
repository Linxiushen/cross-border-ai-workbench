import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(path, dependencies = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(source, {
    module, exports: module.exports,
    require: (name) => dependencies[name] ?? require(name),
    setTimeout, clearTimeout,
  });
  return module.exports;
}

const context = load('../lib/agent-context-status.ts');
const { ContextWindowNotice } = load('../components/agent/context-window-status.tsx', { '@/lib/agent-context-status': context });
const { createSseParser, createAgentDeltaBatcher } = load('../lib/agent-stream.ts');
const sample = { type: 'context_window', estimatedInputTokens: 4800, inputLimitTokens: 6000, omittedTurns: 2, compactedToolResults: 3, omittedEvidence: 1 };
const render = (status) => renderToStaticMarkup(React.createElement(ContextWindowNotice, { status }));

test('optional context events require finite safe nonnegative counts and a positive input limit', () => {
  const decoded = context.decodeContextWindowEvent(sample);
  assert.equal(decoded.estimatedInputTokens, 4800);
  assert.equal(decoded.omittedTurns, 2);
  assert.equal(decoded.type, undefined);
  assert.equal(context.decodeContextWindowEvent(null), null);
  assert.equal(context.decodeContextWindowEvent({ ...sample, type: 'text_delta' }), null);
  for (const key of ['estimatedInputTokens', 'inputLimitTokens', 'omittedTurns', 'compactedToolResults', 'omittedEvidence']) {
    for (const value of [undefined, '1', -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(context.decodeContextWindowEvent({ ...sample, [key]: value }), null, `${key}: ${value}`);
    }
  }
  assert.equal(context.decodeContextWindowEvent({ ...sample, inputLimitTokens: 0 }), null);
});

test('no telemetry or no reduction produces no UI, even near the input limit', () => {
  assert.equal(render(null), '');
  const status = context.decodeContextWindowEvent({ ...sample, estimatedInputTokens: 5999, omittedTurns: 0, compactedToolResults: 0, omittedEvidence: 0 });
  assert.equal(context.hasContextReduction(status), false);
  assert.equal(render(status), '');
});

test('reduction produces one quiet collapsed explanation with concrete counts', () => {
  const markup = render(context.decodeContextWindowEvent(sample));
  assert.match(markup, /<details class=/);
  assert.doesNotMatch(markup, /<details[^>]+\bopen\b|role="alert"/);
  assert.match(markup, /<summary[^>]*>本轮上下文已精简<\/summary>/);
  for (const text of ['2 轮较早对话', '3 项工具结果', '1 项参考资料仅保留摘录或未加入', '聊天记录仍然保留', '关键事实', '4,800 / 6,000 tokens']) assert.ok(markup.includes(text), text);
});

test('tool-only compaction does not claim conversation history was omitted', () => {
  const markup = render(context.decodeContextWindowEvent({ ...sample, omittedTurns: 0, omittedEvidence: 0 }));
  assert.match(markup, /3 项工具结果已精简/);
  assert.doesNotMatch(markup, /轮较早对话|参考资料|关键事实/);
});

test('bounded history read is disclosed without inventing an omitted-turn count', () => {
  const status = context.decodeContextWindowEvent({ ...sample, historyTruncated: true, omittedTurns: 0, compactedToolResults: 0, omittedEvidence: 0 });
  assert.match(render(status), /较早的历史仅按需引用摘录/);
  assert.doesNotMatch(render(status), /0 轮/);
});

test('a streamed context control event preserves delta order and never becomes assistant text', () => {
  const assistant = [];
  let status = null;
  const delivery = createAgentDeltaBatcher((event) => {
    if (event.type === 'text_delta') assistant.push(event.delta);
    if (event.type === 'context_window') status = context.decodeContextWindowEvent(event);
  });
  const parser = createSseParser((json) => delivery.push(JSON.parse(json)));
  const wire = [{ type: 'text_delta', delta: '回答' }, { type: 'text_delta', delta: '内容' }, sample, { type: 'done' }]
    .map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join('');
  for (const char of wire) parser.push(char);
  parser.finish();
  delivery.flush();
  delivery.cancel();
  assert.equal(assistant.join(''), '回答内容');
  assert.equal(status.omittedTurns, 2);
  assert.match(render(status), /本轮上下文已精简/);
});
