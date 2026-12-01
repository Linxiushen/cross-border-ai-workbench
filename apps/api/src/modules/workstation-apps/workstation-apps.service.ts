import { BadGatewayException, BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { createOutlineProject, exportConversation, validateImportedGraph } from './chatgraph.contract';
import { WORKSTATION_APPS } from './workstation-catalog';

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

@Injectable()
export class WorkstationAppsService {
  private readonly imports = new Map<string, Promise<unknown>>();
  constructor(private readonly prisma: PrismaService) {}

  catalog() {
    return { reviewedAt: '2026-11-03', apps: WORKSTATION_APPS };
  }

  private config(): URL | null {
    const raw = process.env.CHATGRAPH_BASE_URL?.trim();
    if (!raw) return null;
    try {
      const url = new URL(raw);
      // Deployment chooses the sole destination. No request parameter can change it.
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error();
      if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error();
      return url;
    } catch { throw new ServiceUnavailableException('知识服务地址配置无效；请配置 HTTPS 根地址或本机 HTTP 根地址。'); }
  }

  private async call(path: '/api/health' | '/api/config' | '/api/import', body?: unknown) {
    const base = this.config();
    if (!base) throw new ServiceUnavailableException('知识服务尚未连接。');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), body ? 120_000 : 5000);
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const key = process.env.CHATGRAPH_API_KEY?.trim();
      response = await fetch(new URL(path, base), {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        if ([401, 403].includes(response.status)) throw new ServiceUnavailableException('知识服务拒绝了连接，请检查部署端鉴权配置。');
        if (response.status === 429) throw new ServiceUnavailableException('知识服务正在处理其他任务，请稍后重试。');
        throw new BadGatewayException(`知识服务暂时无法处理请求（HTTP ${response.status}）。`);
      }
      if (!response.headers.get('content-type')?.includes('application/json')) throw new BadGatewayException('知识服务未返回 JSON，请检查连接地址。');
      reader = response.body?.getReader();
      if (!reader) throw new BadGatewayException('知识服务返回了空响应。');
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_RESPONSE_BYTES) { controller.abort(); throw new BadGatewayException('知识服务结果超过 8 MiB，请拆分会话。'); }
        chunks.push(chunk.value);
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
      catch { throw new BadGatewayException('知识服务返回了无效 JSON。'); }
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException(controller.signal.aborted ? '知识服务响应超时，请先检查任务状态再重试。' : '无法连接知识服务，请确认 ChatGraph 已启动。');
    } finally {
      clearTimeout(timeout);
      // Rejected status/types and bounded-reader failures may leave a body open.
      // Cancel it before releasing the reader so repeated failures free sockets.
      if (reader) {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      } else { await response?.body?.cancel().catch(() => {}); }
    }
  }

  async status() {
    const checkedAt = new Date().toISOString();
    if (!process.env.CHATGRAPH_BASE_URL?.trim()) return { configured: false, reachable: false, aiConfigured: false, checkedAt, message: '知识服务尚未连接' };
    try {
      const health = await this.call('/api/health') as { ok?: boolean };
      const config = await this.call('/api/config') as { aiConfigured?: boolean; version?: string; hosted?: boolean };
      if (health?.ok !== true) throw new BadGatewayException('知识服务健康检查未通过。');
      return { configured: true, reachable: true, aiConfigured: config?.aiConfigured === true, version: typeof config?.version === 'string' ? config.version.slice(0, 64) : null, checkedAt, message: '知识服务已连接' };
    } catch (error) {
      return { configured: true, reachable: false, aiConfigured: false, checkedAt, message: error instanceof Error ? error.message : '知识服务不可用' };
    }
  }

  async export(tenantId: string, userId: string, conversationId: string) {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId, userId },
      select: { id: true, title: true, messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 501, select: { id: true, role: true, content: true } } },
    });
    if (!conversation) throw new NotFoundException('会话不存在。');
    if (conversation.messages.length > 500) throw new BadRequestException('一次最多整理 500 条消息，请先拆分会话。');
    return exportConversation(conversation.title, conversation.messages);
  }

  async import(tenantId: string, userId: string, conversationId: string, mode: 'outline' | 'ai' = 'outline') {
    const input = await this.export(tenantId, userId, conversationId);
    if (mode === 'outline' && input.messages.length > 199) throw new BadRequestException('原文整理一次最多支持 199 条文字消息，请先拆分会话。');
    const key = `${tenantId}:${userId}:${conversationId}:${mode}`;
    const existing = this.imports.get(key);
    if (existing) return existing;
    // In-flight coalescing is per owner. Results are never put into a shared graph library.
    const operation = (async () => {
      if (mode === 'ai') {
        const status = await this.status();
        if (!status.reachable || !status.aiConfigured) throw new ServiceUnavailableException('知识服务尚未配置可用模型，请先使用原文整理。');
      }
      const value = await this.call('/api/import', { text: JSON.stringify(input), title: input.title, platform: 'Neptune Agent', complete: 'provided', mode });
      const graph = validateImportedGraph(value, input.messages, mode);
      return { graph, sourceConversationId: conversationId, engine: 'chatgraph', persisted: false, generatedAt: new Date().toISOString() };
    })();
    this.imports.set(key, operation);
    try { return await operation; }
    finally { this.imports.delete(key); }
  }

  async project(tenantId: string, userId: string, conversationId: string) {
    return createOutlineProject(await this.export(tenantId, userId, conversationId));
  }
}
