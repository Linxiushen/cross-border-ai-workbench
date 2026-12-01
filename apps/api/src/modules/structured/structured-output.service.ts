import { Injectable, Logger, Optional, BadRequestException } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z, ZodTypeAny } from 'zod';
import { ModelRouterService } from '../router/model-router.service';
import { abortable } from '../../common/abortable';
import { ModelGatewayService } from '../model-gateway/model-gateway.service';
import { GatewayLlmTransport, GatewayTarget } from '../agent/runtime/gateway-llm.transport';

export interface StructuredJSONSchema {
  type: 'object';
  properties: Record<string, any>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface StructuredCompleteInput<T = any> {
  /** 系统指令（描述任务）+ user prompt */
  system: string;
  user: string;
  /** JSON Schema —— Claude tool_use 会强制按这个出 */
  schema: StructuredJSONSchema;
  /** 工具 / "function" 名（仅是 Claude 看的，hint 用，对返回值无影响） */
  toolName?: string;
  /** 模型档位，默认 haiku */
  model?: 'haiku' | 'sonnet' | 'opus';
  /** 校验失败时最多重试几次（带 error 反馈给 LLM 让它改） */
  maxRetries?: number;
  /** 调用者上下文（埋点） */
  tenantId?: string;
  userId?: string;
  reasonTag?: string;
  /** Parent workflow attempt cancellation; forwarded to provider I/O. */
  signal?: AbortSignal;
  /** Explicit tenant-owned gateway; never fall back to global credentials. */
  connectionId?: string;
  modelId?: string;
}

const MODEL_OVERRIDE = process.env.LLM_MODEL_OVERRIDE?.trim();
const TIER_TO_MODEL = MODEL_OVERRIDE
  ? { haiku: MODEL_OVERRIDE, sonnet: MODEL_OVERRIDE, opus: MODEL_OVERRIDE }
  : {
      haiku: 'claude-haiku-4-5-20251001',
      sonnet: 'claude-sonnet-4-6',
      opus: 'claude-opus-4-7',
    };

/**
 * StructuredOutputService — 强制 LLM 返回 schema-valid JSON.
 *
 * 思路（Hermes / OpenAI 结构化输出同样原理）:
 *   利用 Anthropic 原生 tool_use —— 给一个"假工具" `respond_with_structured_output`，
 *   它的 input_schema 就是你想要的 JSON schema。Claude 想要"调用"它就必须按 schema 出。
 *   服务器拦截这个 tool_use 块，把 input 当结果返回（不真的执行任何工具）。
 *
 * 为什么这比 prompt 让 LLM "请用 JSON 回答" 可靠:
 *   - JSON 模式只是 hint，Claude 仍可能加 ```json 包裹、加前言、漏字段
 *   - tool_use 是 SDK 层强约束 —— LLM 不出符合 schema 的 input 就根本不能调用
 *   - 失败时拿到原始 schema validation error，retry 时反馈给 LLM 自我修正
 *
 * 用法 (replace HyDE/judge/reflexion 等内部 LLM 调用的手撕 JSON parse):
 *   const r = await structured.complete<{ pass: boolean; issues: string[] }>({
 *     system: '...', user: '...',
 *     schema: { type: 'object', properties: { pass: { type: 'boolean' }, issues: { type: 'array', items: { type: 'string' } } }, required: ['pass', 'issues'] },
 *   });
 *   if (r.ok) console.log(r.data.pass);
 */
@Injectable()
export class StructuredOutputService {
  private readonly logger = new Logger(StructuredOutputService.name);
  private readonly client: Anthropic | null;
  private stats = { calls: 0, firstTryOk: 0, retriedOk: 0, failed: 0 };

  constructor(
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly gateway?: ModelGatewayService,
    @Optional() private readonly transport?: GatewayLlmTransport,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key
      ? new Anthropic({ apiKey: key, maxRetries: 0, timeout: 60_000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) })
      : null;
  }

  /**
   * Zod variant —— 接受 zod schema，自动转 JSON Schema 给 Anthropic + 用 zod parse 做强校验。
   * 比手撕 JSON Schema 类型安全 + 支持 nested object / discriminated union / refinement。
   *
   * Returns the zod-inferred type when ok.
   */
  async completeZod<S extends ZodTypeAny>(
    input: Omit<StructuredCompleteInput, 'schema'> & { schema: S },
  ): Promise<
    | { ok: true; data: z.infer<S>; tries: number }
    | { ok: false; error: string; tries: number }
  > {
    input.signal?.throwIfAborted();
    const jsonSchema = zodToJsonSchema(input.schema);
    const r = await this.complete<any>({ ...input, schema: jsonSchema as any });
    if (!r.ok) return r as any;
    // 二次 zod parse —— 更严格（refinement / enum / nested constraints）
    const parsed = input.schema.safeParse(r.data);
    if (!parsed.success) {
      return { ok: false, error: `zod validation: ${parsed.error.message.slice(0, 300)}`, tries: r.tries };
    }
    return { ok: true, data: parsed.data, tries: r.tries };
  }

  async complete<T = any>(input: StructuredCompleteInput<T>): Promise<
    | { ok: true; data: T; tries: number }
    | { ok: false; error: string; tries: number }
  > {
    input.signal?.throwIfAborted();
    let target: GatewayTarget | undefined;
    if (input.connectionId !== undefined) {
      if (!input.tenantId || !input.connectionId.trim()) return { ok: false, error: 'Tenant and model connection are required', tries: 0 };
      if (!this.gateway || !this.transport) return { ok: false, error: 'Model gateway unavailable', tries: 0 };
      try {
        target = await abortable(() => this.gateway!.resolve(input.tenantId!, input.connectionId!, input.modelId), input.signal);
        input.signal?.throwIfAborted();
      } catch {
        input.signal?.throwIfAborted();
        return { ok: false, error: 'Selected tenant model connection could not be resolved', tries: 0 };
      }
      if (target.capabilities?.toolCalling === false) return { ok: false, error: 'Selected model does not support structured tool output', tries: 0 };
    } else if (input.modelId !== undefined) {
      return { ok: false, error: 'An explicit model requires its tenant model connection', tries: 0 };
    } else if (!this.client) return { ok: false, error: 'ANTHROPIC_API_KEY missing', tries: 0 };
    this.stats.calls++;
    const model = target?.modelId ?? TIER_TO_MODEL[input.model ?? 'haiku'];
    const maxRetries = Number.isFinite(input.maxRetries) ? Math.max(0, Math.min(Math.floor(input.maxRetries!), 3)) : 1;
    const toolName = input.toolName ?? 'respond_with_structured_output';
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(toolName)) return { ok: false, error: 'Invalid structured tool name', tries: 0 };

    let lastError: string | null = null;
    let tries = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      input.signal?.throwIfAborted();
      tries++;
      try {
        const userBlock = lastError
          ? `${input.user}\n\n[previous attempt's tool_input was invalid: ${lastError}]\nPlease produce a valid response.`
          : input.user;

        const res = target ? await this.completeGateway(target, input, userBlock, toolName) : await abortable(() => this.client!.messages.create({
          model,
          max_tokens: 1500,
          system: input.system,
          tools: [
            {
              name: toolName,
              description: 'Return the structured response.',
              input_schema: input.schema as any,
            },
          ],
          tool_choice: { type: 'tool', name: toolName } as any, // 强制 LLM 用这个工具
          messages: [{ role: 'user', content: userBlock }],
        }, { signal: input.signal }), input.signal);
        input.signal?.throwIfAborted();

        this.router?.record({
          model,
          inputTokens: res.usage?.input_tokens ?? 0,
          outputTokens: res.usage?.output_tokens ?? 0,
          tenantId: input.tenantId,
          userId: input.userId,
          routerReason: input.reasonTag ?? 'structured_output',
        });

        // Some Messages-compatible providers return end_turn with a complete tool block.
        // A valid-looking JSON object can also arrive in a truncated or paused turn.
        if (res.stop_reason !== 'tool_use' && res.stop_reason !== 'end_turn') {
          lastError = 'model did not complete its structured decision';
          continue;
        }
        const tools = res.content.filter((block) => block.type === 'tool_use');
        const toolUse = tools[0];
        if (tools.length !== 1 || toolUse?.type !== 'tool_use' || toolUse.name !== toolName) {
          lastError = 'model must invoke the structured tool exactly once';
          continue;
        }
        const data = toolUse.input as T;
        // 二次 schema validation（防 Anthropic 偶尔越界）
        const validation = validateAgainstSchema(data, input.schema);
        if (!validation.ok) {
          lastError = validation.error ?? 'validation failed';
          continue;
        }

        if (attempt === 0) this.stats.firstTryOk++;
        else this.stats.retriedOk++;
        return { ok: true, data, tries: attempt + 1 };
      } catch (e: any) {
        input.signal?.throwIfAborted();
        // SDK errors can contain request URLs, provider response text or prompts.
        const status = Number(e?.status);
        lastError = `structured provider request failed${Number.isInteger(status) && status >= 400 && status <= 599 ? ` (HTTP ${status})` : ''}`;
        this.logger.warn(`structured attempt ${attempt + 1} failed: ${lastError}`);
        if (status === 401 || status === 403 || status === 404) break;
      }
    }
    this.stats.failed++;
    return { ok: false, error: lastError ?? 'unknown', tries };
  }

  getStats() {
    return { ...this.stats };
  }

  private async completeGateway(target: GatewayTarget, input: StructuredCompleteInput, user: string, toolName: string) {
    const signal = input.signal ?? AbortSignal.timeout(60_000);
    const answer = await abortable(() => this.transport!.complete(
      target,
      `${input.system}\nReturn the response by calling ${toolName} exactly once. Do not call any other tool.`,
      [{ role: 'user', content: user }],
      [{ name: toolName, description: 'Return the structured response.', input_schema: input.schema }],
      signal, () => {}, { outputTokens: 1500 },
    ), signal);
    signal.throwIfAborted();
    return {
      usage: { input_tokens: answer.tokensIn, output_tokens: answer.tokensOut },
      stop_reason: answer.truncated ? 'max_tokens' : 'tool_use',
      content: !answer.truncated && answer.toolCalls.length === 1
        ? [{ type: 'tool_use' as const, name: answer.toolCalls[0].name, input: JSON.parse(answer.toolCalls[0].arguments) }]
        : [],
    };
  }
}

/**
 * Zod → JSON Schema converter (极简版，覆盖 Anthropic tool_use 实际支持的 shape).
 *
 * 支持: object/string/number/boolean/array/enum/literal/optional/union/record/nullable.
 * 不支持: refinement (zod 二次校验自己抓) / transform / lazy / branded.
 *
 * 生产可换 zod-to-json-schema 库；这里避免增加依赖。
 */
export function zodToJsonSchema(schema: ZodTypeAny): any {
  // zod v4 自带 z.toJSONSchema()，覆盖 min/max/int/enum/nested/record 全部分支。
  try {
    const native = (z as any).toJSONSchema?.(schema, { target: 'draft-2020-12' });
    if (native && typeof native === 'object') {
      delete native.$schema;
      stripAdditionalProps(native);
      return native;
    }
  } catch {
    // 落到下面手写 fallback（zod v3 / 旧版）
  }
  return legacyZodToJsonSchema(schema);
}

/** 递归删掉 additionalProperties:false（Anthropic tool schema 不需要这么严） */
function stripAdditionalProps(node: any): void {
  if (!node || typeof node !== 'object') return;
  if (node.additionalProperties === false) delete node.additionalProperties;
  if (node.properties) for (const v of Object.values(node.properties)) stripAdditionalProps(v);
  if (node.items) stripAdditionalProps(node.items);
  if (Array.isArray(node.anyOf)) node.anyOf.forEach(stripAdditionalProps);
}

/** zod v3 手写转换（fallback） */
function legacyZodToJsonSchema(schema: ZodTypeAny): any {
  const def = (schema as any)._def;
  const typeName = def?.typeName;

  switch (typeName) {
    case 'ZodObject': {
      const shape = (schema as any).shape;
      const properties: Record<string, any> = {};
      const required: string[] = [];
      for (const [k, v] of Object.entries<any>(shape)) {
        // 检查 .isOptional() —— ZodOptional 标记或 ZodDefault 都视为非必填
        const propDef = (v as any)._def;
        const isOptional = propDef.typeName === 'ZodOptional' || propDef.typeName === 'ZodDefault';
        properties[k] = zodToJsonSchema(isOptional ? propDef.innerType : v);
        if (!isOptional) required.push(k);
      }
      const result: any = { type: 'object', properties };
      if (required.length > 0) result.required = required;
      return result;
    }
    case 'ZodString': {
      const result: any = { type: 'string' };
      const checks = def.checks ?? [];
      for (const c of checks) {
        if (c.kind === 'min') result.minLength = c.value;
        if (c.kind === 'max') result.maxLength = c.value;
      }
      return result;
    }
    case 'ZodNumber': {
      const result: any = { type: 'number' };
      const checks = def.checks ?? [];
      if (checks.some((c: any) => c.kind === 'int')) result.type = 'integer';
      for (const c of checks) {
        if (c.kind === 'min') result.minimum = c.value;
        if (c.kind === 'max') result.maximum = c.value;
      }
      return result;
    }
    case 'ZodBoolean':
      return { type: 'boolean' };
    case 'ZodArray':
      return { type: 'array', items: zodToJsonSchema(def.type) };
    case 'ZodEnum':
      return { type: 'string', enum: def.values };
    case 'ZodLiteral':
      return { const: def.value };
    case 'ZodOptional':
    case 'ZodDefault':
      return zodToJsonSchema(def.innerType);
    case 'ZodNullable': {
      const inner = zodToJsonSchema(def.innerType);
      // JSON Schema 不直接支持 nullable —— 用 anyOf
      return { anyOf: [inner, { type: 'null' }] };
    }
    case 'ZodUnion':
      return { anyOf: def.options.map((o: any) => zodToJsonSchema(o)) };
    case 'ZodDiscriminatedUnion':
      return { anyOf: Array.from(def.options.values()).map((o: any) => zodToJsonSchema(o)) };
    case 'ZodRecord':
      return { type: 'object', additionalProperties: zodToJsonSchema(def.valueType) };
    case 'ZodAny':
    case 'ZodUnknown':
      return {};
    default:
      // Fallback: 当作 object 让 LLM 试试
      return { type: 'object' };
  }
}

/**
 * 极简 JSON Schema validator —— 只做 required + type 检查，足以拦截大多数 LLM 越界。
 * 生产用 ajv 替换；这里避免新依赖。
 */
export function validateAgainstSchema(data: any, schema: StructuredJSONSchema): { ok: boolean; error?: string } {
  if (typeof data !== 'object' || data === null) {
    return { ok: false, error: `expected object, got ${typeof data}` };
  }
  for (const req of schema.required ?? []) {
    if (!(req in data)) return { ok: false, error: `missing required field '${req}'` };
  }
  for (const [k, propSchema] of Object.entries(schema.properties ?? {})) {
    if (!(k in data)) continue;
    const v = data[k];
    const expected = (propSchema as any).type;
    if (expected === 'string' && typeof v !== 'string') return { ok: false, error: `field '${k}' should be string` };
    if (expected === 'number' && typeof v !== 'number') return { ok: false, error: `field '${k}' should be number` };
    if (expected === 'integer' && (typeof v !== 'number' || !Number.isInteger(v))) {
      return { ok: false, error: `field '${k}' should be integer` };
    }
    if (expected === 'boolean' && typeof v !== 'boolean') return { ok: false, error: `field '${k}' should be boolean` };
    if (expected === 'array' && !Array.isArray(v)) return { ok: false, error: `field '${k}' should be array` };
    if (expected === 'object' && (typeof v !== 'object' || v === null || Array.isArray(v))) {
      return { ok: false, error: `field '${k}' should be object` };
    }
    // enum
    const enums = (propSchema as any).enum;
    if (Array.isArray(enums) && !enums.includes(v)) {
      return { ok: false, error: `field '${k}' must be one of ${JSON.stringify(enums)}` };
    }
  }
  return { ok: true };
}
