import { Inject, Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { Observable } from 'rxjs';
import * as Papa from 'papaparse';
import { SpanStatusCode } from '@opentelemetry/api';
import { PrismaService } from '../../common/prisma.service';
import { AGENT_RUNTIME, AgentRuntime, AgentMessage } from './runtime/agent-runtime.interface';
import { AgentEvent } from '../../mcp/mcp.types';
import { SafetyService } from '../safety/safety.service';
import { TraceRecorderService } from '../agent-observability/trace-recorder.service';
import { getTracer } from '../../common/tracing/tracer';
import { extractPdfText } from '../ingestion/pdf-extractor';
import { extractReadable } from '../ingestion/html-readability';
import { extOf } from '../asset/file-types';
import { loadXlsxWorkbook, spreadsheetFormat, worksheetToArrays } from '../../mcp/tools/data-file.util';

/**
 * 抹掉模型偶尔原样吐出来的"内部系统脚手架"——这些是注入到 system prompt 的内部块
 * ([Tool chain hint]、[Plan — …]、scratchpad 笔记)，qwen-max 有时会照抄进可见回复里。
 * 落库前(以及前端渲染前)统一清理，保证用户永远看不到。仅删这些已知内部标记，不动正常正文。
 */
export function stripInternalScaffolding(text: string): string {
  if (!text) return text;
  let t = text;
  // [Tool chain hint] 块通常在回复尾部，模型照抄整段 → 从标记删到结尾。
  t = t.replace(/\n*\[Tool chain hint\][\s\S]*$/gi, '');
  // [Plan — …] / [Plan - …] 内部计划块（删到下一个空行或结尾）。
  t = t.replace(/\n*\[Plan[\s—-][\s\S]*?(?=\n\n|$)/gi, '');
  // 残留碎片：observed → / declared → / (These are hints …) 行。
  t = t.replace(/^[ \t]*(observed|declared)[ \t]*→.*$/gim, '');
  t = t.replace(/^[ \t]*\(These are hints, not requirements[^\n]*$/gim, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AGENT_RUNTIME) private readonly runtime: AgentRuntime,
    private readonly safety: SafetyService,
    private readonly traceRecorder: TraceRecorderService,
  ) {}

  async getOrCreateConversation(tenantId: string, userId: string, conversationId?: string) {
    if (conversationId) {
      const c = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
      if (c && c.tenantId === tenantId) return c;
    }
    return this.prisma.conversation.create({
      data: { tenantId, userId, title: '新对话' },
    });
  }

  async listConversations(tenantId: string, userId: string) {
    return this.prisma.conversation.findMany({
      where: { tenantId, userId, archived: false },
      orderBy: [{ pinned: 'desc' }, { lastMessageAt: 'desc' }],
      take: 50,
    });
  }

  async listMessages(tenantId: string, conversationId: string) {
    const c = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!c || c.tenantId !== tenantId) return [];
    return this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * 硬删除一条对话（及其全部消息）。Message 是唯一对 Conversation 有外键约束的表，
   * 故事务里先删 message 再删 conversation；其余按 conversationId 仅作列存储的表(审批/trace)
   * 无外键约束，删除不会被阻塞（残留行按各自保留策略清理）。仅本人可删。
   */
  async deleteConversation(tenantId: string, userId: string, conversationId: string) {
    const c = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!c || c.tenantId !== tenantId || c.userId !== userId) {
      throw new NotFoundException('conversation not found');
    }
    await this.prisma.$transaction([
      this.prisma.message.deleteMany({ where: { conversationId } }),
      this.prisma.conversation.delete({ where: { id: conversationId } }),
    ]);
    return { deleted: true };
  }

  async appendUserMessage(conversationId: string, content: any) {
    return this.prisma.message.create({
      data: { conversationId, role: 'user', content },
    });
  }

  /**
   * Fork 一条对话：复制 [起始, atMessageId] 之间所有消息到新对话。
   * 用法: 用户在某条 assistant 消息上 "在这里试另一个方向"
   *   - 新对话保留 parentConversationId / forkedAtMessageId 便于 UI 显示分支关系
   *   - messages 是浅拷贝（content JSON 整段复制）—— Claude API 看到的是完全等价的 history
   *   - 不复制 tool_approval_requests / scratchpad —— fork 表示用户想从那一刻重新决定
   *
   * 失败原因: 对话不存在 / atMessageId 不属于这个对话 / 跨租户访问
   */
  async forkConversation(input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    atMessageId: string;
    title?: string;
  }): Promise<{ id: string; messageCount: number }> {
    const parent = await this.prisma.conversation.findUnique({ where: { id: input.conversationId } });
    if (!parent || parent.tenantId !== input.tenantId) {
      throw new BadRequestException('conversation not found or not accessible');
    }
    const cutoff = await this.prisma.message.findUnique({ where: { id: input.atMessageId } });
    if (!cutoff || cutoff.conversationId !== input.conversationId) {
      throw new BadRequestException('message does not belong to this conversation');
    }
    const allMessages = await this.prisma.message.findMany({
      where: { conversationId: input.conversationId, createdAt: { lte: cutoff.createdAt } },
      orderBy: { createdAt: 'asc' },
    });
    // 实际包含 atMessageId 那条（防同毫秒同步排序）—— 用 ID match 兜底
    const idx = allMessages.findIndex((m) => m.id === input.atMessageId);
    const upTo = idx >= 0 ? allMessages.slice(0, idx + 1) : allMessages;

    return this.prisma.$transaction(async (tx) => {
      const forked = await tx.conversation.create({
        data: {
          tenantId: input.tenantId,
          userId: input.userId,
          title: input.title ?? (parent.title ? `${parent.title} (fork)` : '新对话 (fork)'),
          parentConversationId: parent.id,
          forkedAtMessageId: cutoff.id,
        },
      });
      if (upTo.length > 0) {
        await tx.message.createMany({
          data: upTo.map((m) => ({
            conversationId: forked.id,
            role: m.role,
            content: m.content as any,
            model: m.model,
            tokensIn: m.tokensIn,
            tokensOut: m.tokensOut,
            costCredits: m.costCredits,
          })),
        });
        // 更新 lastMessageAt 到最后一条消息时间
        await tx.conversation.update({
          where: { id: forked.id },
          data: { lastMessageAt: upTo[upTo.length - 1].createdAt },
        });
      }
      return { id: forked.id, messageCount: upTo.length };
    });
  }

  /** 列出某对话的所有子分支（fork 自它） */
  async listForks(tenantId: string, conversationId: string) {
    return this.prisma.conversation.findMany({
      where: { tenantId, parentConversationId: conversationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, title: true, forkedAtMessageId: true, createdAt: true, lastMessageAt: true },
    });
  }

  async appendAssistantMessage(
    conversationId: string,
    content: any,
    model = 'mock',
    usage?: { tokensIn?: number; tokensOut?: number; costCredits?: number },
  ) {
    return this.prisma.message.create({
      data: {
        conversationId,
        role: 'assistant',
        content,
        model,
        tokensIn: usage?.tokensIn,
        tokensOut: usage?.tokensOut,
        costCredits: usage?.costCredits,
      },
    });
  }

  /**
   * 把非图片附件(PDF/CSV/TXT/HTML/JSON…)抽成正文文本,拼成一段可注入 LLM 的上下文。
   * 失败/不支持的类型跳过(只 warn)。每个文件截断,避免撑爆上下文。
   */
  private async buildAttachmentContext(
    attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>,
  ): Promise<string> {
    const docs = (attachments ?? []).filter(
      (a) => a.cdnUrl && !/^image\//i.test(a.mimeType) && !/^video\//i.test(a.mimeType),
    );
    if (!docs.length) return '';

    // 支持一次性上传整个文件夹 / 几十份文件：读多份，但用**总字符预算**护住上下文窗口，
    // 按份数均摊每份额度（份数多→每份少），保证再多文件也不撑爆。
    const MAX_DOCS = 40;
    const TOTAL_BUDGET = 160_000; // 跨所有附件的总字符预算
    const picked = docs.slice(0, MAX_DOCS);
    const perFileCap = Math.max(2_000, Math.min(20_000, Math.floor(TOTAL_BUDGET / picked.length)));

    // 并发抽取(各份独立 fetch+解析)，保序，单份失败不影响其余。
    const texts = await this.mapPool(picked, 4, async (a) => {
      try {
        return await this.extractAttachmentText(a);
      } catch (e: any) {
        this.logger.warn(`attachment extract failed (${a.mimeType}): ${e?.message ?? e}`);
        return '';
      }
    });

    const parts: string[] = [];
    let used = 0;
    for (let i = 0; i < picked.length; i++) {
      const t = (texts[i] || '').trim();
      if (t.length < 10 || used >= TOTAL_BUDGET) continue;
      const room = Math.min(perFileCap, TOTAL_BUDGET - used);
      const slice = t.slice(0, room);
      used += slice.length;
      const name = this.attachmentName(picked[i].cdnUrl);
      parts.push(`【附件: ${name} (${picked[i].mimeType})】\n${slice}${t.length > slice.length ? '\n…(内容已截断)' : ''}`);
    }
    if (!parts.length) return '';
    const omitted = docs.length - picked.length;
    const header =
      `以下是用户上传的 ${docs.length} 个文件的内容` +
      (omitted > 0 ? `（因数量较多，仅纳入前 ${picked.length} 个，其余 ${omitted} 个未展示，可让用户分批发送）` : '') +
      '，请据此回答用户的问题：';
    return `${header}\n\n${parts.join('\n\n———\n\n')}\n\n`;
  }

  /**
   * 图片附件 → 给 agent 的上下文：自动用 Qwen-VL「看清」每张图（agent 本身看不到图），
   * 把客观产品描述 + source_asset_id 一并喂进去，避免它凭空猜错品类（如把柜子当瑜伽垫）。
   */
  private async buildImageContext(
    attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>,
  ): Promise<string> {
    const imgs = (attachments ?? [])
      .filter((a) => a.assetId && a.cdnUrl && /^image\//i.test(a.mimeType))
      .slice(0, 3); // 限 3 张，控延迟/成本
    if (!imgs.length) return '';
    const descs = await Promise.all(imgs.map((a) => this.describeImageForGen(a.cdnUrl)));
    const lines = imgs.map(
      (a, i) =>
        `- source_asset_id=${a.assetId}（${this.attachmentName(a.cdnUrl)}）：${
          descs[i] ?? '（视觉识别暂不可用，做图前请先调用 vision_analyze 看清该图）'
        }`,
    );
    return (
      `【重要】你看不到图片本身。以下是视觉模型对用户本轮上传图片的客观描述，做生图/改图/写文案时必须严格据此，` +
      `禁止凭空猜测产品品类或颜色（例如把柜子当成瑜伽垫）：\n` +
      lines.join('\n') +
      `\n生图规则：白底主图/场景图/A+图用 image_generate；换色/商品替换/局部重绘/换模特/试穿用 image_edit——` +
      `编辑类必须把对应 source_asset_id 传进去（只有纯文生图 v11_text_to_image 不需要原图）。` +
      `写 prompt 要点：先准确说出产品是什么（用上面的描述）+ 要做的改动 + 需要保留的部分（材质/结构/角度），用词具体。\n\n`
    );
  }

  /** 用 Qwen-VL 客观描述一张图里的产品（供生图 prompt 用）。失败返回 null，绝不阻断对话。 */
  private async describeImageForGen(publicUrl: string): Promise<string | null> {
    const apiKey = (process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY || '').trim();
    if (!apiKey) return null;
    const base = (process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/api/v1').replace(/\/+$/, '');
    const model = process.env.QWEN_VL_MODEL?.trim() || 'qwen-vl-max';
    try {
      const res = await fetch(`${base}/services/aigc/multimodal-generation/generation`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          input: {
            messages: [
              {
                role: 'user',
                content: [
                  { image: publicUrl },
                  { text: '用于电商生图。客观描述这张图里的主体商品：品类是什么、材质、当前颜色、外形与结构特征、风格。80 字内，只陈述事实，不要建议或夸饰。' },
                ],
              },
            ],
          },
          parameters: {},
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const data: any = await res.json().catch(() => null);
      const content = data?.output?.choices?.[0]?.message?.content;
      const text = Array.isArray(content)
        ? content.map((c: any) => c?.text ?? '').join('').trim()
        : typeof data?.output?.text === 'string'
          ? data.output.text.trim()
          : '';
      return text || null;
    } catch {
      return null;
    }
  }

  /** 从资产 URL 取原始文件名（用于在附件内容前标注是哪份文件）。 */
  private attachmentName(url: string): string {
    try {
      const u = (url || '').split('?')[0];
      const seg = decodeURIComponent(u.substring(u.lastIndexOf('/') + 1));
      return seg || 'file';
    } catch {
      return 'file';
    }
  }

  /** 有界并发 map，保持结果顺序。 */
  private async mapPool<T, R>(items: T[], concurrency: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
      for (;;) {
        const i = idx++;
        if (i >= items.length) break;
        out[i] = await fn(items[i], i);
      }
    });
    await Promise.all(workers);
    return out;
  }

  /**
   * 把资产的**公网** URL 改写成容器**内网**可直连的 MinIO 地址。
   * 生产里 cdnUrl 用的是 S3_PUBLIC_ENDPOINT(= api 公网域名),API 容器 fetch 自己的公网域名会
   * hairpin NAT 失败 → 附件永远读不到。改写成 S3_ENDPOINT(neptune-minio:9000 内网)就稳了。
   */
  private toInternalAssetUrl(url: string): string {
    const pub = (process.env.S3_PUBLIC_ENDPOINT || '').replace(/\/+$/, '');
    const internal = (process.env.S3_ENDPOINT || '').replace(/\/+$/, '');
    if (pub && internal && url.startsWith(pub)) return internal + url.slice(pub.length);
    return url;
  }

  private async extractAttachmentText(a: { cdnUrl: string; mimeType: string }): Promise<string> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await fetch(this.toInternalAssetUrl(a.cdnUrl), { signal: ctrl.signal });
      // 不要静默返回空字符串 —— 否则 agent 不知道文件没读到、会照样瞎编。如实告知。
      if (!res.ok) return `[附件读取失败:HTTP ${res.status},无法获取该文件内容]`;
      const mime = (a.mimeType || '').toLowerCase();
      const ext = extOf(a.cdnUrl); // cdnUrl 末段是带原始文件名的 key，扩展名比 MIME 更可靠
      const spreadsheet = spreadsheetFormat(a.cdnUrl, a.cdnUrl, mime);
      const isDocx = /wordprocessingml/.test(mime) || ext === 'docx';
      const isLegacyOffice =
        /msword|ms-powerpoint|presentationml|opendocument\.(text|presentation)/.test(mime) ||
        ['doc', 'ppt', 'pptx', 'odt', 'odp'].includes(ext);

      if (mime.includes('pdf') || ext === 'pdf') {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 15 * 1024 * 1024) return '[PDF 过大，已跳过]';
        const r = extractPdfText(buf);
        return r.text || '[PDF 无可抽取文本，可能是扫描件/图片型]';
      }
      if (spreadsheet === 'unsupported') {
        return `[暂不支持 ${ext || mime} 表格，请转换为 .xlsx 或 CSV 后再上传]`;
      }
      if (spreadsheet === 'xlsx') {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 15 * 1024 * 1024) return '[表格过大，已跳过]';
        return await this.extractSpreadsheet(buf);
      }
      if (isDocx) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 15 * 1024 * 1024) return '[Word 文档过大，已跳过]';
        return await this.extractDocx(buf);
      }
      if (isLegacyOffice) {
        return `[该文件为旧版/二进制 Office 格式(${ext || mime})，暂无法自动抽取文本；如需读取内容，请另存为 PDF / xlsx / docx / csv 后再上传]`;
      }
      if (mime.includes('html') || ext === 'html' || ext === 'htm') {
        return extractReadable(await res.text()).text;
      }
      // text / csv / tsv / json / markdown / xml / yaml / plain 等纯文本族
      const txt = await res.text();
      return txt.length > 2_000_000 ? txt.slice(0, 2_000_000) : txt;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Excel 工作簿 → 每个工作表转成 CSV 文本（模型能直接读 CSV）。 */
  private async extractSpreadsheet(buf: Buffer): Promise<string> {
    try {
      const wb = await loadXlsxWorkbook(buf);
      const parts: string[] = [];
      for (const ws of wb.worksheets.slice(0, 12)) {
        const csv = Papa.unparse(worksheetToArrays(ws));
        if (csv.trim()) parts.push(`# 工作表: ${ws.name}\n${csv.length > 100_000 ? csv.slice(0, 100_000) + '\n…(已截断)' : csv}`);
      }
      return parts.length ? parts.join('\n\n') : '[表格为空]';
    } catch (e: any) {
      return `[表格解析失败: ${e?.message ?? e}]`;
    }
  }

  /** Word .docx → 纯文本（mammoth）。旧版 .doc 二进制格式不支持。 */
  private async extractDocx(buf: Buffer): Promise<string> {
    try {
      const mammoth: any = await import('mammoth');
      const r = await mammoth.extractRawText({ buffer: buf });
      return (r?.value || '').trim() || '[Word 文档无可抽取文本]';
    } catch (e: any) {
      return `[Word 文档解析失败: ${e?.message ?? e}]`;
    }
  }

  converse(opts: {
    conversationId: string;
    tenantId: string;
    userId: string;
    userText: string;
    attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>;
  }): Observable<AgentEvent> {
    return new Observable<AgentEvent>((subscriber) => {
      // OTel: open a span that covers the entire turn (safety scan → persist →
      // runtime stream → close). The span is ended in complete/error paths
      // below; recordException + ERROR status mirror withSpan() semantics.
      const span = getTracer('neptune.agent').startSpan('agent.converse', {
        attributes: {
          'neptune.entry': 'converse',
          'neptune.tenant_id': opts.tenantId,
          'neptune.user_id': opts.userId,
          'neptune.conversation_id': opts.conversationId,
          'neptune.runtime': this.runtime.name,
          'neptune.input.chars': opts.userText?.length ?? 0,
          'neptune.has_attachments': !!(opts.attachments && opts.attachments.length > 0),
        },
      });
      let spanEnded = false;
      const endSpan = (err?: unknown) => {
        if (spanEnded) return;
        spanEnded = true;
        try {
          if (err) {
            span.recordException(err as any);
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: (err as any)?.message ?? String(err),
            });
          }
          span.end();
        } catch {
          /* swallow tracer errors so they never propagate to the SSE client */
        }
      };
      (async () => {
        // 0. 安全扫描 — 阻断 prompt injection / jailbreak，PII 脱敏后再持久化
        const verdict = this.safety.shouldBlock(opts.userText);
        if (verdict.block) {
          this.logger.warn(`[safety] blocked tenant=${opts.tenantId}: ${verdict.reason}`);
          span.setAttribute('neptune.safety.blocked', true);
          span.setAttribute('neptune.safety.reason', verdict.reason ?? 'unknown');
          const messageId = crypto.randomUUID();
          subscriber.next({ type: 'message_start', messageId });
          const refusal = `⚠️ 检测到风险输入 (${verdict.reason})。\n为保障平台安全，本条请求已被拒绝。请重新组织措辞。`;
          for (const ch of refusal) subscriber.next({ type: 'text_delta', delta: ch });
          subscriber.next({ type: 'message_complete', messageId, stopReason: 'error' });
          subscriber.next({ type: 'done', conversationId: opts.conversationId });
          subscriber.complete();
          endSpan();
          return;
        }
        const safeText = this.safety.redact(opts.userText);

        // 0. 去重：双击 / 中断后重发会把同一条用户消息存两遍、答两遍。若同一对话上一条就是
        //    同样文本、且在 12s 内的 user 消息(说明上次请求还没产出助手回复)，判为重复提交 →
        //    直接 done 收尾，不重复落库、不重复跑模型。这是兜底守门(前端守卫也可能被绕过)。
        const lastMsg = await this.prisma.message.findFirst({
          where: { conversationId: opts.conversationId },
          orderBy: { createdAt: 'desc' },
          select: { role: true, content: true, createdAt: true },
        });
        if (lastMsg && lastMsg.role === 'user') {
          const prevText =
            typeof lastMsg.content === 'string' ? lastMsg.content : ((lastMsg.content as any)?.text ?? '');
          if (prevText === safeText && Date.now() - new Date(lastMsg.createdAt).getTime() < 12_000) {
            subscriber.next({ type: 'done', conversationId: opts.conversationId } as any);
            subscriber.complete();
            endSpan();
            return;
          }
        }

        // 1. 持久化用户消息（PII 已脱敏）
        await this.appendUserMessage(opts.conversationId, {
          text: safeText,
          originalLength: opts.userText.length,
          piiHits: verdict.hits.filter(h => h.kind.startsWith('pii_')).length,
          attachments: opts.attachments,
        });

        // 1b. 若是新对话（title=="新对话"），用首条 user 文本作标题
        const conv = await this.prisma.conversation.findUnique({ where: { id: opts.conversationId } });
        if (conv && (!conv.title || conv.title === '新对话') && opts.userText) {
          await this.prisma.conversation.update({
            where: { id: opts.conversationId },
            data: { title: opts.userText.slice(0, 24) },
          });
        }

        // 2. 取最近 20 条 history
        const history = await this.prisma.message.findMany({
          where: { conversationId: opts.conversationId },
          orderBy: { createdAt: 'asc' },
          take: 40,
        });

        const turnHistory: AgentMessage[] = history.map((m) => {
          const c: any = m.content;
          return {
            role: m.role as 'user' | 'assistant',
            content: typeof c === 'string' ? c : (c.text ?? JSON.stringify(c)),
            attachments: c?.attachments,
          };
        });

        // 2b. 文件附件(PDF/CSV/TXT/HTML 等非图片) → 抽取正文,注入到最后一条 user 消息
        //     让 LLM(Qwen) 能"读"文件内容。持久化的消息仍是用户原文(标题/列表干净)。
        const attachmentContext = await this.buildAttachmentContext(opts.attachments);
        if (attachmentContext) {
          const last = turnHistory[turnHistory.length - 1];
          if (last && last.role === 'user') last.content = attachmentContext + last.content;
        }

        // 2c. 图片附件 → 自动用 Qwen-VL「看清」产品 + 暴露 asset_id，避免 agent 看不见图而猜错品类
        //     (buildAttachmentContext 只抽非图片正文；图片本身模型看不到，必须把视觉描述注进去)
        const imageNote = await this.buildImageContext(opts.attachments);
        if (imageNote) {
          const last = turnHistory[turnHistory.length - 1];
          if (last && last.role === 'user') last.content = imageNote + last.content;
        }

        // 3. 执行 agent runtime
        const runTraceId = await this.traceRecorder.openRun({
          tenantId: opts.tenantId,
          conversationId: opts.conversationId,
          model: this.runtime.name,
        });
        const spanIdByToolUseId = new Map<string, string | null>();

        let assistantText = '';
        const toolResults: any[] = [];
        const toolNames = new Map<string, string>();
        // Aggregate billing across all turns in this converse() call. The runtime
        // can emit multiple billing_charged events (one per LLM turn / tool loop),
        // but the Message row only stores totals — sum tokens, credits, keep last balance.
        let totalTokensIn = 0;
        let totalTokensOut = 0;
        let totalCostCredits = 0;
        let lastBalanceAfter: number | null = null;

        const inner = this.runtime.converse({
          conversationId: opts.conversationId,
          tenantId: opts.tenantId,
          userId: opts.userId,
          history: turnHistory,
        });

        inner.subscribe({
          next: (event) => {
            if (event.type === 'text_delta') assistantText += event.delta;
            if (event.type === 'billing_charged') {
              totalTokensIn += event.tokensIn ?? 0;
              totalTokensOut += event.tokensOut ?? 0;
              totalCostCredits += event.credits ?? 0;
              lastBalanceAfter = event.balanceAfter;
            }
            if (event.type === 'tool_use_start') {
              toolNames.set(event.toolUseId, event.name);
              if (runTraceId) {
                this.traceRecorder
                  .recordToolStart({
                    tenantId: opts.tenantId,
                    runTraceId,
                    toolName: event.name,
                    input: (event as any).input,
                  })
                  .then((spanId) => spanIdByToolUseId.set(event.toolUseId, spanId));
              }
            }
            if (event.type === 'tool_result') {
              toolResults.push({ ...event, name: toolNames.get(event.toolUseId) });
              const spanId = spanIdByToolUseId.get(event.toolUseId);
              if (spanId) {
                this.traceRecorder.recordToolEnd({
                  spanId,
                  status: (event as any).isError ? 'error' : 'ok',
                  output: (event as any).result ?? (event as any).output,
                  errorMessage: (event as any).isError
                    ? String((event as any).result ?? (event as any).error ?? 'tool error')
                    : undefined,
                });
              }
            }
            subscriber.next(event);
          },
          error: (err) => {
            if (runTraceId) {
              this.traceRecorder.closeRun({
                runTraceId,
                status: 'failed',
                errorReason: err?.message ?? String(err),
              });
            }
            endSpan(err);
            // 不要让前端卡死在"生成中…"：发一条可见错误 + 正常 done 收尾（而不是 subscriber.error，
            // 后者会让 SSE 直接断开、前端永远等不到 done → 输入框一直禁用）。
            try {
              subscriber.next({
                type: 'text_delta',
                delta: (assistantText ? '\n\n' : '') + `⚠️ 出错了：${err?.message ?? '请求处理失败'}，请重试。`,
              } as any);
              subscriber.next({ type: 'message_complete', stopReason: 'error' } as any);
              subscriber.next({ type: 'done', conversationId: opts.conversationId } as any);
            } catch {
              /* ignore */
            }
            subscriber.complete();
          },
          complete: async () => {
            // 4. 持久化助手回复（含 token / credit 计数，便于前端历史回放显示花费）
            //    落库前清掉模型偶尔吐出来的内部脚手架（[Tool chain hint] / [Plan —] 等），绝不留痕。
            await this.appendAssistantMessage(
              opts.conversationId,
              { text: stripInternalScaffolding(assistantText), toolResults, balanceAfter: lastBalanceAfter },
              this.runtime.name,
              {
                tokensIn: totalTokensIn || undefined,
                tokensOut: totalTokensOut || undefined,
                costCredits: totalCostCredits || undefined,
              },
            );
            await this.prisma.conversation.update({
              where: { id: opts.conversationId },
              data: { lastMessageAt: new Date() },
            });
            if (runTraceId) {
              await this.traceRecorder.closeRun({ runTraceId, status: 'done' });
            }
            span.setAttribute('neptune.output.chars', assistantText.length);
            span.setAttribute('neptune.tool_calls', toolResults.length);
            endSpan();
            subscriber.complete();
          },
        });
      })().catch((err) => {
        endSpan(err);
        subscriber.error(err);
      });
    });
  }
}
