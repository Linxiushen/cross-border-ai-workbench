import { describe, expect, it } from 'vitest';
import { validateToolArguments } from './tool-arguments';
const check = (schema: Record<string, unknown>, args: Record<string, unknown>) => validateToolArguments({ name: 'test', inputSchema: schema }, args);
describe('MCP argument validation', () => {
  it('enforces nested types, required fields, bounds, enum and unknown properties', () => {
    const schema = { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 10 }, tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, maxItems: 2 } }, required: ['limit'], additionalProperties: false };
    expect(() => check(schema, { limit: 2, tags: ['a'] })).not.toThrow();
    for (const args of [{}, { limit: 0 }, { limit: 2.5 }, { limit: 11 }, { limit: 1, tags: ['c'] }, { limit: 1, extra: true }]) expect(() => check(schema, args)).toThrow(/inputSchema/);
  });
  it.each(['contains', 'pattern', '$ref', 'if', 'dependentRequired'])('fails closed instead of ignoring unsupported %s', (key) => {
    expect(() => check({ type: 'object', properties: { value: { type: 'string', [key]: true } } }, { value: 'x' })).toThrow(/尚不支持/);
  });
  it('allows omitted optional regex fields but blocks calls that apply their constraints', () => {
    const schema = { type: 'object', properties: {
      query: { type: 'string', minLength: 1 }, objective: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 10 },
      conversationId: { type: 'string', pattern: '^conversation-' },
      includeDomains: { type: 'array', items: { type: 'string', pattern: '^[a-z.]+$' } },
    }, required: ['query'], additionalProperties: false };
    expect(() => check(schema, { query: 'public documentation', objective: 'find sources', limit: 3 })).not.toThrow();
    expect(() => check(schema, { query: 'public documentation', conversationId: 'conversation-test' })).toThrow(/尚不支持/);
    expect(() => check(schema, { query: 'public documentation', includeDomains: ['example.com'] })).toThrow(/尚不支持/);
    expect(() => check(schema, { query: 'public documentation', includeDomains: [] })).not.toThrow();
    expect(() => check(schema, { query: '', limit: 0 })).toThrow(/inputSchema/);
  });
  it('checks nested optional and additional-property schemas only when applied', () => {
    const schema = { type: 'object', properties: {
      options: { type: 'object', properties: { limit: { type: 'integer', minimum: 1 }, domain: { type: 'string', pattern: '^example' } }, additionalProperties: false },
    }, additionalProperties: { type: 'string', pattern: '^extra' } };
    expect(() => check(schema, {})).not.toThrow();
    expect(() => check(schema, { options: { limit: 1 } })).not.toThrow();
    expect(() => check(schema, { options: { domain: 'example.com' } })).toThrow(/尚不支持/);
    expect(() => check(schema, { extra: 'extra-value' })).toThrow(/尚不支持/);
    expect(() => check(schema, { options: { limit: 0 } })).toThrow(/inputSchema/);
    expect(() => check(schema, { options: { unknown: true } })).toThrow(/inputSchema/);
  });
  it('still rejects malformed child-schema containers even when they are unused', () => {
    for (const declaration of [{ items: ['string'] }, { additionalProperties: 1 }, { properties: { absent: 'string' } }]) {
      expect(() => check({ type: 'object', ...declaration }, {})).toThrow(/尚不支持/);
    }
  });
  it.each(['oneOf', 'anyOf'])('fails closed for applied unknown %s alternatives in either order', (composition) => {
    const known = { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] };
    const unknown = { type: 'object', properties: { value: { type: 'string', pattern: '^x$' } }, required: ['value'] };
    for (const alternatives of [[known, unknown], [unknown, known]]) {
      expect(() => check({ type: 'object', [composition]: alternatives }, { value: 'y' })).toThrow(/尚不支持/);
    }
  });
  it('keeps conditional schemas blocked when applied and preserves allOf sibling constraints', () => {
    expect(() => check({ type: 'object', if: { required: ['value'] }, then: { required: ['other'] } }, {})).toThrow(/尚不支持/);
    const schema = { type: 'object', allOf: [{ properties: { value: { type: 'string' }, optional: { type: 'string', pattern: '^x$' } } }], required: ['value'], maxProperties: 1 };
    expect(() => check(schema, { value: 'ok' })).not.toThrow();
    expect(() => check(schema, {})).toThrow(/inputSchema/);
    expect(() => check(schema, { value: 'ok', extra: true })).toThrow(/inputSchema/);
    expect(() => check(schema, { value: 'ok', optional: 'x' })).toThrow(/尚不支持/);
  });
  it('enforces required properties even when not declared in properties', () => {
    expect(() => check({ type: 'object', required: ['unlisted'] }, {})).toThrow(/inputSchema/);
    expect(() => check({ type: 'object', required: ['unlisted'] }, { unlisted: true })).not.toThrow();
  });
  it('applies enum and const alongside sibling type and length constraints', () => {
    expect(() => check({ type: 'object', properties: { value: { type: 'string', enum: ['a'], minLength: 2 } } }, { value: 'a' })).toThrow(/inputSchema/);
    expect(() => check({ type: 'object', properties: { value: { type: 'number', const: 'a' } } }, { value: 'a' })).toThrow(/inputSchema/);
  });
  it('counts string lengths in Unicode code points', () => {
    expect(() => check({ type: 'object', properties: { value: { type: 'string', minLength: 2 } } }, { value: '🌍' })).toThrow(/inputSchema/);
  });
  it('enforces oneOf exclusivity, unique arrays and object property bounds', () => {
    expect(() => check({ type: 'object', oneOf: [{ required: ['a'] }, { required: ['b'] }] }, { a: 1, b: 1 })).toThrow(/inputSchema/);
    expect(() => check({ type: 'object', properties: { values: { type: 'array', uniqueItems: true } }, minProperties: 1 }, { values: [{ a: 1, b: 2 }, { b: 2, a: 1 }] })).toThrow(/inputSchema/);
    expect(() => check({ type: 'object', minProperties: 1 }, {})).toThrow(/inputSchema/);
  });
  it('rejects invalid JSON values instead of silently serializing them to null', () => {
    for (const args of [{ value: NaN }, { value: Infinity }, { value: undefined }]) expect(() => check({ type: 'object' }, args)).toThrow(/JSON 对象/);
  });
  it('bounds applied schema nesting without traversing unused optional properties', () => {
    let schema: Record<string, unknown> = { type: 'string' }; for (let index = 0; index < 20; index++) schema = { type: 'object', properties: { child: schema } };
    expect(() => check(schema, {})).not.toThrow();
    let args: any = 'leaf'; for (let index = 0; index < 20; index++) args = { child: args };
    expect(() => check(schema, args)).toThrow(/尚不支持/);
  });
});
