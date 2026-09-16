import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { zodToJsonSchema, validateAgainstSchema } from './structured-output.service';

describe('zodToJsonSchema — zod → JSON Schema', () => {
  it('object 含 required + optional', () => {
    const schema = z.object({ a: z.string(), b: z.number().optional() });
    const js = zodToJsonSchema(schema);
    expect(js.type).toBe('object');
    expect(js.required).toEqual(['a']);
    expect(js.properties.a.type).toBe('string');
    expect(js.properties.b.type).toBe('number');
  });

  it('string min/max → minLength/maxLength', () => {
    const js = zodToJsonSchema(z.string().min(3).max(10));
    expect(js.minLength).toBe(3);
    expect(js.maxLength).toBe(10);
  });

  it('number().int() → integer', () => {
    const js = zodToJsonSchema(z.number().int().min(0).max(10));
    expect(js.type).toBe('integer');
    expect(js.minimum).toBe(0);
    expect(js.maximum).toBe(10);
  });

  it('boolean / array', () => {
    expect(zodToJsonSchema(z.boolean()).type).toBe('boolean');
    const arr = zodToJsonSchema(z.array(z.string()));
    expect(arr.type).toBe('array');
    expect(arr.items.type).toBe('string');
  });

  it('enum → string + enum 值', () => {
    const js = zodToJsonSchema(z.enum(['a', 'b', 'c']));
    expect(js.type).toBe('string');
    expect(js.enum).toEqual(['a', 'b', 'c']);
  });

  it('nested object', () => {
    const schema = z.object({ outer: z.object({ inner: z.string() }) });
    const js = zodToJsonSchema(schema);
    expect(js.properties.outer.type).toBe('object');
    expect(js.properties.outer.properties.inner.type).toBe('string');
  });

  it('default 字段携带 default 值', () => {
    const schema = z.object({ x: z.number().default(5) });
    const js = zodToJsonSchema(schema);
    expect(js.properties.x.default).toBe(5);
    expect(js.properties.x.type).toBe('number');
  });

  it('array of objects', () => {
    const schema = z.array(z.object({ id: z.string(), n: z.number() }));
    const js = zodToJsonSchema(schema);
    expect(js.type).toBe('array');
    expect(js.items.type).toBe('object');
    expect(js.items.required.sort()).toEqual(['id', 'n']);
  });

  it('record → additionalProperties', () => {
    const js = zodToJsonSchema(z.record(z.string(), z.any()));
    expect(js.type).toBe('object');
    expect(js).toHaveProperty('additionalProperties');
  });
});

describe('validateAgainstSchema — 运行时校验', () => {
  const schema = {
    type: 'object' as const,
    properties: {
      name: { type: 'string' },
      age: { type: 'integer' },
      active: { type: 'boolean' },
      tags: { type: 'array' },
      verdict: { type: 'string', enum: ['ok', 'bad'] },
    },
    required: ['name', 'age'],
  };

  it('合法对象通过', () => {
    expect(validateAgainstSchema({ name: 'x', age: 5 }, schema).ok).toBe(true);
  });

  it('缺 required 失败', () => {
    const r = validateAgainstSchema({ name: 'x' }, schema);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('age');
  });

  it('类型不符失败', () => {
    expect(validateAgainstSchema({ name: 'x', age: 'five' }, schema).ok).toBe(false);
    expect(validateAgainstSchema({ name: 123, age: 5 }, schema).ok).toBe(false);
  });

  it('integer 拒绝小数', () => {
    expect(validateAgainstSchema({ name: 'x', age: 5.5 }, schema).ok).toBe(false);
  });

  it('boolean / array 类型校验', () => {
    expect(validateAgainstSchema({ name: 'x', age: 1, active: 'yes' }, schema).ok).toBe(false);
    expect(validateAgainstSchema({ name: 'x', age: 1, tags: 'a' }, schema).ok).toBe(false);
    expect(validateAgainstSchema({ name: 'x', age: 1, active: true, tags: [] }, schema).ok).toBe(true);
  });

  it('enum 越界失败', () => {
    expect(validateAgainstSchema({ name: 'x', age: 1, verdict: 'maybe' }, schema).ok).toBe(false);
    expect(validateAgainstSchema({ name: 'x', age: 1, verdict: 'ok' }, schema).ok).toBe(true);
  });

  it('非对象失败', () => {
    expect(validateAgainstSchema(null, schema).ok).toBe(false);
    expect(validateAgainstSchema('str', schema).ok).toBe(false);
    expect(validateAgainstSchema([], schema).ok).toBe(false);
  });

  it('zod schema 经 zodToJsonSchema 后校验一致', () => {
    const zschema = z.object({ verdict: z.enum(['ok', 'weak']), score: z.number().int() });
    const js = zodToJsonSchema(zschema);
    expect(validateAgainstSchema({ verdict: 'ok', score: 8 }, js).ok).toBe(true);
    expect(validateAgainstSchema({ verdict: 'nope', score: 8 }, js).ok).toBe(false);
  });
});
