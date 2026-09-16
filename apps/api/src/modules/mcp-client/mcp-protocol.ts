/**
 * 极简 MCP 客户端 —— JSON-RPC 2.0 over **Streamable HTTP**(2025-03-26 规范，当前标准)。
 * 自建、零新依赖、复用 SSRF 防护。够用于：连远端 MCP server → initialize → tools/list → tools/call。
 *
 * 响应可能是 application/json(单个 JSON-RPC 响应) 或 text/event-stream(SSE，含一条或多条 data:)，
 * 两种都解析。会话：initialize 响应头里的 Mcp-Session-Id 会在后续请求里回带。
 *
 * 不实现旧版 HTTP+SSE 双通道传输(transport='sse' 的服务器若兼容 streamable 也能连，否则给出明确报错)。
 */

const PROTOCOL_VERSION = '2025-03-26';
const CLIENT_INFO = { name: 'Neptune.AI', version: '1.0' };

export interface RemoteMcpTool {
  name: string;
  description?: string;
  inputSchema?: any;
}
export interface McpServerInfo {
  name?: string;
  version?: string;
  protocolVersion?: string;
}
export interface McpConnectResult {
  serverInfo: McpServerInfo;
  tools: RemoteMcpTool[];
}
export interface McpCallResult {
  content: Array<{ type: string; text?: string; [k: string]: any }>;
  isError: boolean;
  /** content 里所有 text 拼接，便于喂给 LLM */
  text: string;
  structured?: any;
}

export class McpClientError extends Error {}

interface SessionState {
  url: string;
  authHeader?: string | null;
  sessionId?: string;
}

/** 连接并拉工具清单（test / refresh 用）。 */
export async function connectAndListTools(url: string, authHeader?: string | null): Promise<McpConnectResult> {
  assertPublicHttpUrl(url);
  const s: SessionState = { url, authHeader };
  const init = await rpc(s, 'initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: CLIENT_INFO,
  }, 15_000);
  const serverInfo: McpServerInfo = {
    name: init?.serverInfo?.name,
    version: init?.serverInfo?.version,
    protocolVersion: init?.protocolVersion,
  };
  await notify(s, 'notifications/initialized', {});
  const tools = await listAllTools(s);
  return { serverInfo, tools };
}

/** 调远端一个工具（agent 调用时走这里，每次新建会话，无状态代理）。 */
export async function callRemoteTool(
  url: string,
  authHeader: string | null | undefined,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  assertPublicHttpUrl(url);
  const s: SessionState = { url, authHeader };
  await rpc(s, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO }, 15_000);
  await notify(s, 'notifications/initialized', {});
  const res = await rpc(s, 'tools/call', { name: toolName, arguments: args ?? {} }, 60_000);
  const content: any[] = Array.isArray(res?.content) ? res.content : [];
  const text = content
    .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
  return { content, isError: !!res?.isError, text, structured: res?.structuredContent };
}

async function listAllTools(s: SessionState): Promise<RemoteMcpTool[]> {
  const out: RemoteMcpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await rpc(s, 'tools/list', cursor ? { cursor } : {}, 15_000);
    const tools: any[] = Array.isArray(res?.tools) ? res.tools : [];
    for (const t of tools) out.push({ name: t.name, description: t.description, inputSchema: t.inputSchema });
    cursor = res?.nextCursor;
    if (!cursor) break;
  }
  return out;
}

// ─────────────────────────── JSON-RPC over HTTP ───────────────────────────

let rpcSeq = 1;

async function rpc(s: SessionState, method: string, params: any, timeoutMs: number): Promise<any> {
  const id = rpcSeq++;
  const { res, bodyText } = await post(s, { jsonrpc: '2.0', id, method, params }, timeoutMs);
  // 捕获 session id（initialize 后续要回带）
  const sid = res.headers.get('mcp-session-id');
  if (sid) s.sessionId = sid;
  if (!res.ok) {
    throw new McpClientError(`MCP ${method} HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
  }
  const msg = extractJsonRpcMessage(res, bodyText, id);
  if (!msg) throw new McpClientError(`MCP ${method}: 未收到匹配的 JSON-RPC 响应`);
  if (msg.error) throw new McpClientError(`MCP ${method} error ${msg.error.code}: ${msg.error.message}`);
  return msg.result;
}

async function notify(s: SessionState, method: string, params: any): Promise<void> {
  // 通知无 id、无响应（服务器返回 202/200）；失败不致命。
  try {
    await post(s, { jsonrpc: '2.0', method, params }, 10_000);
  } catch {
    /* ignore */
  }
}

async function post(s: SessionState, payload: any, timeoutMs: number): Promise<{ res: Response; bodyText: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
      'User-Agent': 'Neptune-MCP-Client/1.0',
    };
    if (s.authHeader) headers['Authorization'] = s.authHeader;
    if (s.sessionId) headers['Mcp-Session-Id'] = s.sessionId;
    const res = await fetch(s.url, { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
    const bodyText = await res.text();
    return { res, bodyText };
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new McpClientError(`MCP 请求超时(${timeoutMs}ms)`);
    throw new McpClientError(`MCP 连接失败: ${e?.message ?? e}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 从响应体里取出 id 匹配的 JSON-RPC 消息：支持 application/json 与 text/event-stream。 */
function extractJsonRpcMessage(res: Response, bodyText: string, id: number): any | null {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const candidates: any[] = [];
  if (ct.includes('text/event-stream')) {
    // SSE：逐行收集 data: 负载
    for (const line of bodyText.split(/\r?\n/)) {
      const m = /^data:\s?(.*)$/.exec(line);
      if (!m) continue;
      const t = m[1].trim();
      if (!t || t === '[DONE]') continue;
      const parsed = tryJson(t);
      if (parsed) candidates.push(parsed);
    }
  } else {
    const parsed = tryJson(bodyText);
    if (Array.isArray(parsed)) candidates.push(...parsed);
    else if (parsed) candidates.push(parsed);
  }
  // 优先 id 精确匹配；否则取第一个带 result/error 的
  return candidates.find((m) => m && m.id === id) ?? candidates.find((m) => m && (m.result !== undefined || m.error)) ?? null;
}

function tryJson(t: string): any | null {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

// ─────────────────────────── SSRF guard ───────────────────────────

/** 只允许 http(s) 且非内网/本机/链路本地地址。与 custom-mcp 同口径。 */
export function assertPublicHttpUrl(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new McpClientError('MCP server URL 非法');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new McpClientError('MCP server URL 必须是 http(s)://');
  }
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local')
  ) {
    throw new McpClientError(`MCP server host "${host}" 不被允许`);
  }
  if (isPrivateIp(host)) {
    throw new McpClientError(`MCP server host "${host}" 在内网/回环段，已拒绝（SSRF 防护）`);
  }
}

function isPrivateIp(host: string): boolean {
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = parseInt(v4[1], 10);
    const b = parseInt(v4[2], 10);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (host.startsWith('[')) return isPrivateIp(host.slice(1, -1));
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe80:')) return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  return false;
}
