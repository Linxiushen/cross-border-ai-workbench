import { BadRequestException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import type { RemoteMcpTool } from './mcp-protocol';

/** Explicit bounded subset of JSON Schema, with sibling constraints applied together.
 * Unsupported constraints fail closed on each applied schema node. Optional
 * properties and array items that are absent have no applied child schema.
 */
const METADATA = ['$schema', 'title', 'description', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly'];
const LENGTHS = ['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties'];
const NUMBERS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];
const COMPOSITIONS = ['anyOf', 'allOf', 'oneOf'];
const KEYS = new Set([...METADATA, ...LENGTHS, ...NUMBERS, ...COMPOSITIONS, 'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items', 'uniqueItems']);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
class UnsupportedSchemaError extends Error {}

export function validateToolArguments(tool: RemoteMcpTool, args: Record<string, unknown>): void {
  try {
    if (!record(args) || !jsonValue(args, 0) || Buffer.byteLength(JSON.stringify(args)) > 256 * 1024) throw new Error();
  } catch { throw new BadRequestException('MCP 参数必须是 JSON 对象，且不超过 256 KiB / 32 层嵌套'); }
  const budget = { nodes: 20_000 };
  try {
    if (!matches(tool.inputSchema, args, budget, 0)) throw new Error();
  } catch (error) {
    if (error instanceof UnsupportedSchemaError) throw new BadRequestException('该工具的 JSON Schema 包含客户端尚不支持或非法的已应用约束；已阻止调用，请使用兼容的工具定义');
    throw new BadRequestException('MCP 参数不符合该工具的 inputSchema，或超过验证复杂度上限');
  }
}

/** Check one applied node only. Traversal belongs to matches(), so an unused
 * optional property cannot reject unrelated, otherwise valid arguments. */
function supportedNode(schema: unknown, depth: number): void {
  if (typeof schema === 'boolean') return;
  if (!record(schema) || depth > 16 || Object.keys(schema).some((key) => !KEYS.has(key))) throw new Error();
  if (schema.$schema !== undefined && !['https://json-schema.org/draft/2020-12/schema', 'http://json-schema.org/draft-07/schema#'].includes(schema.$schema as string)) throw new Error();
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.length || types.some((type) => !TYPES.has(type as string)) || new Set(types).size !== types.length) throw new Error();
  }
  for (const key of LENGTHS) if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || (schema[key] as number) < 0)) throw new Error();
  for (const key of NUMBERS) if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) throw new Error();
  if (schema.multipleOf !== undefined && (schema.multipleOf as number) <= 0) throw new Error();
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length || schema.enum.length > 1000 || !jsonValue(schema.enum, 0))) throw new Error();
  if ('const' in schema && !jsonValue(schema.const, 0)) throw new Error();
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string') || new Set(schema.required).size !== schema.required.length)) throw new Error();
  if (schema.properties !== undefined && (!record(schema.properties) || Object.values(schema.properties).some((child) => typeof child !== 'boolean' && !record(child)))) throw new Error();
  for (const key of ['items', 'additionalProperties']) if (schema[key] !== undefined && typeof schema[key] !== 'boolean' && !record(schema[key])) throw new Error();
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== 'boolean') throw new Error();
  for (const key of COMPOSITIONS) if (schema[key] !== undefined) {
    if (!Array.isArray(schema[key]) || !(schema[key] as unknown[]).length || (schema[key] as unknown[]).length > 20) throw new Error();
  }
}

function matches(schema: any, value: unknown, budget: { nodes: number }, depth: number): boolean {
  if (--budget.nodes < 0 || depth > 32) throw new Error();
  try { supportedNode(schema, depth); } catch { throw new UnsupportedSchemaError(); }
  if (typeof schema === 'boolean') return schema;
  if (schema.type !== undefined && !(Array.isArray(schema.type) ? schema.type : [schema.type]).some((type: string) => hasType(value, type))) return false;
  if (schema.enum && !schema.enum.some((candidate: unknown) => isDeepStrictEqual(candidate, value))) return false;
  if (Object.hasOwn(schema, 'const') && !isDeepStrictEqual(schema.const, value)) return false;
  if (schema.allOf && !schema.allOf.every((child: unknown) => matches(child, value, budget, depth + 1))) return false;
  // Evaluate every alternative, even after a known match. An unsupported branch
  // is unknown, not false; ignoring it could incorrectly satisfy oneOf exclusivity.
  // anyOf deliberately uses the same conservative rule instead of bypassing an
  // applied unsupported branch when an earlier alternative already matched.
  if (schema.anyOf && !schema.anyOf.map((child: unknown) => matches(child, value, budget, depth + 1)).some(Boolean)) return false;
  if (schema.oneOf && schema.oneOf.map((child: unknown) => matches(child, value, budget, depth + 1)).filter(Boolean).length !== 1) return false;
  if (typeof value === 'string') {
    const length = Array.from(value).length; // JSON Schema counts Unicode code points.
    if (schema.minLength !== undefined && length < schema.minLength || schema.maxLength !== undefined && length > schema.maxLength) return false;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum ||
      schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum || schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) return false;
    if (schema.multipleOf !== undefined) { const ratio = value / schema.multipleOf; if (!Number.isFinite(ratio) || Math.abs(ratio - Math.round(ratio)) > Number.EPSILON * Math.max(1, Math.abs(ratio)) * 4) return false; }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems) return false;
    if (schema.uniqueItems && value.some((item, index) => value.slice(0, index).some((other) => { if (--budget.nodes < 0) throw new Error(); return isDeepStrictEqual(item, other); }))) return false;
    if (schema.items !== undefined && !value.every((item) => matches(schema.items, item, budget, depth + 1))) return false;
  }
  if (record(value)) {
    const keys = Object.keys(value);
    if (schema.minProperties !== undefined && keys.length < schema.minProperties || schema.maxProperties !== undefined && keys.length > schema.maxProperties) return false;
    if (schema.required?.some((key: string) => !Object.hasOwn(value, key))) return false;
    for (const key of keys) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) { if (!matches(schema.properties[key], value[key], budget, depth + 1)) return false; }
      else if (schema.additionalProperties !== undefined && !matches(schema.additionalProperties, value[key], budget, depth + 1)) return false;
    }
  }
  return true;
}
function hasType(value: unknown, type: string): boolean {
  if (type === 'null') return value === null;
  if (type === 'object') return record(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  return typeof value === type;
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)); }
function jsonValue(value: unknown, depth: number): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => jsonValue(item, depth + 1));
  if (record(value)) return Object.values(value).every((item) => jsonValue(item, depth + 1));
  return false;
}
