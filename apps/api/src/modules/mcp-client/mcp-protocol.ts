import { GatewayHttpService } from '../model-gateway/gateway-http.service';

/** Streamable HTTP only. Legacy HTTP+SSE and server-initiated requests are unsupported. */
const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set(['2025-03-26', '2025-06-18', '2025-11-25']);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const sharedHttp = new GatewayHttpService();
export interface RemoteMcpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}
export interface McpServerInfo { name?: string; version?: string; protocolVersion?: string }
export interface McpConnectResult { serverInfo: McpServerInfo; tools: RemoteMcpTool[] }
export interface McpCallResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  isError: boolean; text: string; structured?: unknown;
}
export interface McpRequestOptions { http?: GatewayHttpService; signal?: AbortSignal; timeoutMs?: number }
export class McpClientError extends Error {
  constructor(message: string) { super(message); this.name = 'McpClientError'; }
}
interface SessionState {
  url: string; authHeader?: string | null; sessionId?: string; version?: string;
  http: GatewayHttpService; signal: AbortSignal;
}

export async function connectAndListTools(url: string, authHeader?: string | null, options: McpRequestOptions = {}): Promise<McpConnectResult> {
  return withSession(url, authHeader, options, 30_000, async (session, serverInfo) => ({ serverInfo, tools: await listAllTools(session) }));
}

/** A new short-lived session per invocation; tools/call is never retried. */
export async function callRemoteTool(url: string, authHeader: string | null | undefined, toolName: string, args: Record<string, unknown>, options: McpRequestOptions = {}): Promise<McpCallResult> {
  if (!validToolName(toolName) || !isRecord(args) || jsonSize(args) > 256 * 1024) throw new McpClientError('MCP 工具名称或参数非法（参数上限 256 KiB）');
  return withSession(url, authHeader, options, 60_000, async (session) => {
    const result = await rpc(session, 'tools/call', { name: toolName, arguments: args });
    if (!isRecord(result) || !Array.isArray(result.content) || (result.isError !== undefined && typeof result.isError !== 'boolean') ||
      result.content.some((item: unknown) => !isRecord(item) || typeof item.type !== 'string' || (item.type === 'text' && typeof item.text !== 'string'))) throw new McpClientError('MCP tools/call 返回格式非法');
    const content = result.content as McpCallResult['content'];
    return { content, isError: result.isError === true, text: content.filter((item) => item.type === 'text').map((item) => item.text).join('\n'), structured: result.structuredContent };
  });
}

async function withSession<T>(url: string, authHeader: string | null | undefined, options: McpRequestOptions, defaultTimeout: number, run: (session: SessionState, info: McpServerInfo) => Promise<T>): Promise<T> {
  assertPublicHttpUrl(url);
  if (authHeader && !/^[\x20-\x7e]{1,2000}$/.test(authHeader)) throw new McpClientError('MCP Authorization 必须是单行 ASCII 文本');
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? defaultTimeout, defaultTimeout));
  timer.unref?.();
  const session: SessionState = { url, authHeader, http: options.http ?? sharedHttp, signal: controller.signal };
  try {
    const result = await rpc(session, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'LinkFox-Workbench', version: '1.0' } });
    if (!isRecord(result) || !SUPPORTED_VERSIONS.has(String(result.protocolVersion)) || !isRecord(result.serverInfo) || typeof result.serverInfo.name !== 'string' || typeof result.serverInfo.version !== 'string' || !isRecord(result.capabilities)) throw new McpClientError('MCP initialize 返回格式或协议版本不受支持');
    if (!isRecord(result.capabilities.tools)) throw new McpClientError('MCP server 未声明 tools 能力');
    session.version = result.protocolVersion as string;
    await notify(session, 'notifications/initialized', {});
    return await run(session, { name: result.serverInfo.name.slice(0, 200), version: result.serverInfo.version.slice(0, 100), protocolVersion: session.version });
  } catch (error) {
    if (options.signal?.aborted) throw new McpClientError('MCP 请求已取消');
    if (controller.signal.aborted) throw new McpClientError('MCP 请求超时');
    if (error instanceof McpClientError) throw error;
    // Raw transport errors can contain URLs/credentials; never persist or reflect them.
    throw new McpClientError('MCP 连接失败，请检查地址、管理员网络许可和鉴权配置');
  } finally {
    clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
    if (session.sessionId) {
      try {
        const response = await session.http.request(url, { method: 'DELETE', headers: headers(session), timeoutMs: 1000 });
        await response.body?.cancel();
      } catch { /* Session termination cannot hide the invocation result. */ }
    }
  }
}

async function listAllTools(session: SessionState): Promise<RemoteMcpTool[]> {
  const tools: RemoteMcpTool[] = []; const names = new Set<string>(); const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await rpc(session, 'tools/list', cursor ? { cursor } : {});
    if (!isRecord(result) || !Array.isArray(result.tools)) throw new McpClientError('MCP tools/list 返回格式非法');
    for (const value of result.tools) {
      const tool = parseRemoteTool(value);
      if (names.has(tool.name)) throw new McpClientError('MCP tools/list 存在重复工具名称');
      names.add(tool.name); tools.push(tool);
      if (tools.length > 200) throw new McpClientError('MCP 工具数超过安全上限（200）');
    }
    if (result.nextCursor === undefined) return tools;
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || result.nextCursor.length > 2048 || cursors.has(result.nextCursor)) throw new McpClientError('MCP 工具分页游标非法或重复');
    cursors.add(result.nextCursor); cursor = result.nextCursor;
  }
  throw new McpClientError('MCP 工具分页超过安全上限（10 页）');
}

export function parseRemoteTool(value: unknown): RemoteMcpTool {
  if (!isRecord(value) || !validToolName(value.name) || !isRecord(value.inputSchema) || value.inputSchema.type !== 'object' || jsonSize(value.inputSchema) > 32 * 1024 || (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 16_384))) throw new McpClientError('MCP 工具定义非法或过大');
  const tool: RemoteMcpTool = { name: value.name, inputSchema: value.inputSchema };
  if (typeof value.description === 'string') tool.description = value.description;
  if (value.annotations !== undefined) {
    if (!isRecord(value.annotations)) throw new McpClientError('MCP 工具 annotations 非法');
    tool.annotations = {};
    for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
      const hint = value.annotations[key];
      if (hint !== undefined && typeof hint !== 'boolean') throw new McpClientError('MCP 工具 annotations 非法');
      if (typeof hint === 'boolean') tool.annotations[key] = hint;
    }
    if (typeof value.annotations.title === 'string') tool.annotations.title = value.annotations.title.slice(0, 200);
  }
  return tool;
}

let rpcSequence = 1;
async function rpc(session: SessionState, method: string, params: unknown): Promise<unknown> {
  const id = rpcSequence++;
  const response = await post(session, { jsonrpc: '2.0', id, method, params });
  if (!response.ok) { await response.body?.cancel(); throw new McpClientError(`MCP ${method} HTTP ${response.status}`); }
  if (method === 'initialize') {
    const sid = response.headers.get('mcp-session-id');
    if (sid !== null) {
      if (!/^[\x21-\x7e]{1,256}$/.test(sid)) { await response.body?.cancel(); throw new McpClientError('MCP 会话 ID 非法'); }
      session.sessionId = sid;
    }
  }
  const message = await readRpcResponse(response, id);
  if ('error' in message) {
    if (!isRecord(message.error) || !Number.isInteger(message.error.code)) throw new McpClientError('MCP JSON-RPC error 格式非法');
    throw new McpClientError(`MCP ${method} 返回错误（代码 ${message.error.code}）`);
  }
  return message.result;
}
async function notify(session: SessionState, method: string, params: unknown): Promise<void> {
  const response = await post(session, { jsonrpc: '2.0', method, params });
  await response.body?.cancel();
  if (!response.ok) throw new McpClientError(`MCP ${method} HTTP ${response.status}`);
}
function post(session: SessionState, payload: unknown): Promise<Response> {
  return session.http.request(session.url, { method: 'POST', headers: headers(session), body: JSON.stringify(payload), signal: session.signal, timeoutMs: 60_000 });
}
function headers(session: SessionState): Record<string, string> {
  return { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(session.version ? { 'MCP-Protocol-Version': session.version } : {}), ...(session.authHeader ? { Authorization: session.authHeader } : {}), ...(session.sessionId ? { 'Mcp-Session-Id': session.sessionId } : {}) };
}

/** Own and cancel streams: SSE can stay open after the matching RPC reply. */
async function readRpcResponse(response: Response, id: number): Promise<Record<string, unknown>> {
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!['application/json', 'text/event-stream'].includes(mime) || !response.body) { await response.body?.cancel(); throw new McpClientError('MCP 响应必须是 JSON 或 SSE'); }
  const reader = response.body.getReader(); const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = ''; let data: string[] = []; let received = 0;
  const candidate = (text: string): Record<string, unknown> | undefined => {
    let message: unknown;
    try { message = JSON.parse(text); } catch { throw new McpClientError('MCP 返回非法 JSON'); }
    if (!isRecord(message) || message.jsonrpc !== '2.0') throw new McpClientError('MCP 返回非法 JSON-RPC 消息');
    if (typeof message.method === 'string') {
      if ('id' in message) throw new McpClientError('当前 MCP 客户端不支持服务端请求');
      return undefined;
    }
    if (message.id !== id) throw new McpClientError('MCP 响应 ID 与请求不匹配');
    if (('result' in message) === ('error' in message)) throw new McpClientError('MCP 响应必须包含 result 或 error');
    return message;
  };
  const event = () => { const payload = data.join('\n'); data = []; return payload ? candidate(payload) : undefined; };
  const lines = (final: boolean): Record<string, unknown> | undefined => {
    let newline: RegExpExecArray | null;
    while ((newline = /[\r\n]/.exec(buffer))) {
      const index = newline.index;
      // A CR at a chunk boundary may be the first half of CRLF.
      if (!final && buffer[index] === '\r' && index === buffer.length - 1) break;
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + (buffer[index] === '\r' && buffer[index + 1] === '\n' ? 2 : 1));
      if (!line) { const message = event(); if (message) return message; }
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    return undefined;
  };
  try {
    if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES) throw new McpClientError('MCP 响应超过 2 MiB 安全上限');
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        buffer += decoder.decode();
        if (mime === 'text/event-stream') { const message = lines(true); if (message) return message; }
        break;
      }
      received += chunk.value.byteLength;
      if (received > MAX_RESPONSE_BYTES) throw new McpClientError('MCP 响应超过 2 MiB 安全上限');
      buffer += decoder.decode(chunk.value, { stream: true });
      if (mime !== 'text/event-stream') continue;
      const message = lines(false); if (message) return message;
    }
    if (mime === 'application/json') { const message = candidate(buffer); if (message) return message; }
    else {
      if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, '').replace(/\r$/, ''));
      const message = event(); if (message) return message;
    }
    throw new McpClientError('MCP 未返回匹配的 JSON-RPC 响应');
  } finally { try { await reader.cancel(); } catch { /* Transport already closed. */ } reader.releaseLock(); }
}

/** Every outbound request additionally performs DNS resolution, IP vetting and pinning. */
export function assertPublicHttpUrl(endpoint: string): void {
  try {
    const url = sharedHttp.validateUrl(endpoint); const host = url.hostname.toLowerCase();
    const allowed = (process.env.MODEL_GATEWAY_ALLOWED_ORIGINS ?? '').split(/[\s,]+/).includes(url.origin);
    if (!allowed && (host === 'localhost' || /\.(localhost|local|internal)$/.test(host))) throw new Error();
  } catch { throw new McpClientError('MCP URL 必须是无内嵌凭据、查询、片段的公网 HTTP(S) 地址；私网需管理员明确许可'); }
}
function validToolName(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(value); }
function isRecord(value: unknown): value is Record<string, any> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function jsonSize(value: unknown): number { try { return Buffer.byteLength(JSON.stringify(value)); } catch { return Number.POSITIVE_INFINITY; } }
