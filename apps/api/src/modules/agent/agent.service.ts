import { Inject, Injectable, Logger, BadRequestException, ConflictException, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Observable, Subscription } from 'rxjs';
import * as Papa from 'papaparse';
import { SpanStatusCode } from '@opentelemetry/api';
import { Prisma, type Asset, type Message } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';
import { AGENT_RUNTIME, AgentRuntime, AgentMessage, AgentTurnRequest, AgentContextEvidence } from './runtime/agent-runtime.interface';
import { gatewayTokenCount } from './runtime/gateway-llm.transport';
import { AgentEvent } from '../../mcp/mcp.types';
import { SafetyService } from '../safety/safety.service';
import { TraceRecorderService, CloseRunInput } from '../agent-observability/trace-recorder.service';
import { getTracer } from '../../common/tracing/tracer';
import { extractPdfText } from '../ingestion/pdf-extractor';
import { extractReadable } from '../ingestion/html-readability';
import { extOf, isAllowedMime } from '../asset/file-types';
import { loadXlsxWorkbook, spreadsheetFormat, worksheetToArrays } from '../../mcp/tools/data-file.util';
import { WorkstationProjectsService } from '../workstation-projects/workstation-projects.service';
import { AGENT_RUN_HEARTBEAT_MS, AgentRunHandle, AgentRunLeaseService, agentRunDatabaseNow } from './runtime/agent-run-lease.service';

type AttachmentReference = { assetId: string; cdnUrl: string; mimeType: string };
type ContextEvidence = AgentContextEvidence & { kind: 'task' | 'attachment' | 'image' | 'history' };
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const HISTORY_MESSAGE_LIMIT = 40;
const OMITTED_HISTORY_EARLY_CANDIDATES = 4;
const OMITTED_HISTORY_RECENT_CANDIDATES = 16;
const OMITTED_HISTORY_EVIDENCE_LIMIT = 8;
const HISTORY_EVIDENCE_CHAR_LIMIT = 4_000;
const HISTORICAL_ARTIFACT_LIMIT = 12;
interface ActiveAgentTurn { stop: () => void; drained: Promise<void> }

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
  private readonly activeTurns = new Set<ActiveAgentTurn>();
  private stopping = false;
  private draining?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AGENT_RUNTIME) private readonly runtime: AgentRuntime,
    private readonly safety: SafetyService,
    private readonly traceRecorder: TraceRecorderService,
    private readonly runLease: AgentRunLeaseService,
    @Optional() private readonly projects?: WorkstationProjectsService,
  ) {}

  /** Called explicitly before Prisma disconnects. RxJS teardown itself cannot
   * await the fenced task/lease/trace writes started by an interrupted turn. */
  stopAndDrain(): Promise<void> {
    if (this.draining) return this.draining;
    this.stopping = true;
    const turns = [...this.activeTurns];
    // Publish the shared promise before invoking callbacks, which may reenter
    // shutdown from a subscriber's completion handler.
    this.draining = Promise.all(turns.map((turn) => turn.drained)).then(() => undefined);
    for (const turn of turns) turn.stop();
    return this.draining;
  }

  onModuleDestroy(): Promise<void> { return this.stopAndDrain(); }

  async taskConversationId(tenantId: string, userId: string, taskId: string, requestedConversationId?: string) {
    if (!this.projects) throw new BadRequestException('项目任务服务不可用');
    // A read through getTask reconciles an expired durable run before this
    // preflight rejects it. Recovery never replays tools; the user must review
    // the interruption and explicitly confirm the plan again.
    const task = await this.projects.getTask(tenantId, userId, taskId);
    if (!['ready', 'review'].includes(task.status)) throw new ConflictException('请先确认任务方案，或等待当前执行完成');
    if (task.conversationId && requestedConversationId && task.conversationId !== requestedConversationId) throw new ConflictException('此任务已绑定其他对话');
    return task.conversationId ?? undefined;
  }

  async getOrCreateConversation(tenantId: string, userId: string, conversationId?: string) {
    if (conversationId) {
      const c = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
      if (c && c.tenantId === tenantId && c.userId === userId) return c;
      throw new NotFoundException('conversation not found');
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

  async listMessages(tenantId: string, userId: string, conversationId: string) {
    const c = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!c || c.tenantId !== tenantId || c.userId !== userId) throw new NotFoundException('conversation not found');
    return this.prisma.message.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * 硬删除一条对话（及其全部消息）。事务里先删 message 再删 conversation，
   * AgentRunLease 随对话级联删除；按 conversationId 仅作列存储的表(审批/trace)
   * 无外键约束，删除不会被阻塞（残留行按各自保留策略清理）。仅本人可删。
   */
  async deleteConversation(tenantId: string, userId: string, conversationId: string) {
    await this.prisma.$transaction(async (db) => {
      const rows = await db.$queryRaw<Array<{ activeRunId: string | null; activeRunLeaseUntil: Date | null }>>(Prisma.sql`
        SELECT "active_run_id" AS "activeRunId", "active_run_lease_until" AS "activeRunLeaseUntil"
        FROM "conversations"
        WHERE "id" = ${conversationId}::uuid
          AND "tenant_id" = ${tenantId}::uuid AND "user_id" = ${userId}::uuid
        FOR UPDATE`);
      const conversation = rows[0];
      if (!conversation) throw new NotFoundException('conversation not found');
      const now = await agentRunDatabaseNow(db);
      if (conversation.activeRunId && conversation.activeRunLeaseUntil && conversation.activeRunLeaseUntil > now) {
        throw new ConflictException('对话仍在执行，请先停止执行后再删除');
      }
      await db.message.deleteMany({ where: { conversationId } });
      await db.conversation.delete({ where: { id: conversationId } });
    });
    return { deleted: true };
  }

  async appendUserMessage(conversationId: string, content: any, db: Prisma.TransactionClient = this.prisma) {
    return db.message.create({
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
    if (!parent || parent.tenantId !== input.tenantId || parent.userId !== input.userId) {
      throw new BadRequestException('conversation not found or not accessible');
    }
    const cutoff = await this.prisma.message.findUnique({ where: { id: input.atMessageId } });
    if (!cutoff || cutoff.conversationId !== input.conversationId) {
      throw new BadRequestException('message does not belong to this conversation');
    }
    const allMessages = await this.prisma.message.findMany({
      where: {
        conversationId: input.conversationId,
        OR: [
          { createdAt: { lt: cutoff.createdAt } },
          { createdAt: cutoff.createdAt, id: { lte: cutoff.id } },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // Source UUID is the deterministic tie-break used by list/history reads.
    // Copied rows get explicit monotonic timestamps because createMany inside
    // one transaction would otherwise assign the same database timestamp.
    let previousCopyMs = Number.NEGATIVE_INFINITY;
    const copies = allMessages.map((message) => {
      const createdAt = new Date(Math.max(message.createdAt.getTime(), previousCopyMs + 1));
      previousCopyMs = createdAt.getTime();
      return { message, createdAt };
    });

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
      if (copies.length > 0) {
        await tx.message.createMany({
          data: copies.map(({ message: m, createdAt }) => ({
            conversationId: forked.id,
            role: m.role,
            content: m.content as any,
            model: m.model,
            tokensIn: m.tokensIn,
            tokensOut: m.tokensOut,
            costCredits: m.costCredits,
            createdAt,
          })),
        });
        // 更新 lastMessageAt 到最后一条消息时间
        await tx.conversation.update({
          where: { id: forked.id },
          data: { lastMessageAt: copies[copies.length - 1].createdAt },
        });
      }
      return { id: forked.id, messageCount: copies.length };
    });
  }

  /** 列出某对话的所有子分支（fork 自它） */
  async listForks(tenantId: string, userId: string, conversationId: string) {
    return this.prisma.conversation.findMany({
      where: { tenantId, userId, parentConversationId: conversationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, title: true, forkedAtMessageId: true, createdAt: true, lastMessageAt: true },
    });
  }

  async appendAssistantMessage(
    conversationId: string,
    content: any,
    model = 'mock',
    usage?: { tokensIn?: number; tokensOut?: number; costCredits?: number },
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return db.message.create({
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

  /** AssetService exposes a tenant-shared asset library. Resolve references
   * against that library instead of trusting URLs or MIME supplied in chat. */
  private attachmentIds(attachments?: AttachmentReference[]): string[] {
    if (!attachments?.length) return [];
    if (!Array.isArray(attachments) || attachments.length > 40 || attachments.some((a) => !a || typeof a.assetId !== 'string' || typeof a.cdnUrl !== 'string' || typeof a.mimeType !== 'string')) {
      throw new BadRequestException('附件格式无效或超过 40 个文件');
    }
    const ids = attachments.map((a) => a.assetId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('请勿重复引用同一附件');
    return ids;
  }

  private async resolveAttachments(tenantId: string, attachments?: AttachmentReference[], assets?: ReadonlyMap<string, Asset>): Promise<AttachmentReference[]> {
    const ids = this.attachmentIds(attachments);
    if (!ids.length) return [];
    const rows = assets ?? new Map((await this.prisma.asset.findMany({ where: { tenantId, id: { in: ids } } })).map((asset) => [asset.id, asset]));
    return attachments!.map((reference) => {
      const asset = rows.get(reference.assetId);
      if (!asset || asset.tenantId !== tenantId) throw new NotFoundException('附件不存在或不属于当前工作空间');
      if (asset.moderationStatus !== 'passed' || !asset.cdnUrl) throw new BadRequestException('附件尚未完成上传或不可使用');
      const mimeType = asset.mimeType.toLowerCase().split(';')[0].trim();
      if (!isAllowedMime(mimeType)) throw new BadRequestException('不支持该附件类型');
      if (reference.cdnUrl !== asset.cdnUrl || reference.mimeType.toLowerCase().split(';')[0].trim() !== mimeType) throw new BadRequestException('附件引用与资产记录不一致，请重新选择文件');
      const endpoint = (process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || 'http://localhost:9000').replace(/\/+$/, '');
      const bucket = process.env.S3_BUCKET || 'linkfox-assets';
      const prefix = `s3://${bucket}/`;
      const storageKey = asset.storageUrl.startsWith(prefix) ? asset.storageUrl.slice(prefix.length) : '';
      if (!storageKey || !['upload', 'generated'].some((kind) => storageKey.startsWith(`${kind}/${tenantId}/`)) || /[\\%?#\u0000-\u0020]/.test(storageKey) || storageKey.split('/').some((part) => part === '.' || part === '..' || !part)) {
        throw new BadRequestException('附件未存入工作空间存储，请重新上传');
      }
      const expected = `${endpoint}/${bucket}/${storageKey}`;
      let parsed: URL;
      try { parsed = new URL(expected); } catch { throw new BadRequestException('附件存储地址无效'); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || asset.cdnUrl !== expected) throw new BadRequestException('附件存储地址不匹配，请重新上传');
      if (!/^image\//.test(mimeType) && !/^video\//.test(mimeType) && asset.sizeBytes !== null && asset.sizeBytes !== undefined && asset.sizeBytes > BigInt(MAX_ATTACHMENT_BYTES)) throw new BadRequestException('文档附件最大支持 15 MB');
      return { assetId: asset.id, cdnUrl: asset.cdnUrl, mimeType };
    });
  }

  /**
   * History is text-only. Old attachment URLs are never replayed or fetched: an
   * opaque asset id is enough to let the model refer to an earlier artifact,
   * while the receiving tool remains responsible for tenant authorization.
   */
  private buildTurnHistory(history: Message[]): AgentMessage[] {
    const result: AgentMessage[] = [];
    for (const message of history) {
      const content: any = message.content;
      if (message.role === 'assistant' && content && typeof content === 'object' && content.failed === true) continue;
      const text = typeof content === 'string' ? content : typeof content?.text === 'string' ? content.text : '';
      if (!text.trim() || (message.role !== 'user' && message.role !== 'assistant')) continue;
      result.push({ role: message.role, content: text, sourceId: message.id });
    }
    return result;
  }

  /** History arrives oldest first. Keep the most recently referenced distinct assets. */
  private historicalArtifactEvidence(history: Message[]): ContextEvidence[] {
    const seen = new Set<string>();
    const imageIds: string[] = [];
    const attachmentIds: string[] = [];
    for (let i = history.length - 1; i >= 0 && seen.size < HISTORICAL_ARTIFACT_LIMIT; i--) {
      const message = history[i];
      if (message.role !== 'user') continue;
      const refs = (message.content as any)?.attachments;
      if (!Array.isArray(refs)) continue;
      for (const ref of refs) {
        const id = typeof ref?.assetId === 'string' ? ref.assetId.trim() : '';
        if (!id || id.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id) || seen.has(id)) continue;
        const target = typeof ref?.mimeType === 'string' && ref.mimeType.toLowerCase().startsWith('image/')
          ? imageIds
          : attachmentIds;
        seen.add(id);
        target.push(id);
        if (seen.size >= HISTORICAL_ARTIFACT_LIMIT) break;
      }
    }
    const evidence: ContextEvidence[] = [];
    if (attachmentIds.length) evidence.push({
      kind: 'attachment',
      text: `较早消息引用过这些文件资源 ID（按消息由近到远，本轮未重新读取内容）：${attachmentIds.join('、')}`,
    });
    if (imageIds.length) evidence.push({
      kind: 'image',
      text: `较早消息引用过这些图片资源 ID（按消息由近到远，本轮未重新读取图片）：${imageIds.join('、')}`,
    });
    return evidence;
  }

  private omittedHistoryEvidence(history: Message[]): ContextEvidence {
    const snippets: string[] = [];
    let used = 0;
    for (const message of history) {
      const content: any = message.content;
      const text = (typeof content === 'string' ? content : typeof content?.text === 'string' ? content.text : '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) continue;
      const room = HISTORY_EVIDENCE_CHAR_LIMIT - used;
      if (room <= 0) break;
      const excerpt = text.slice(0, Math.min(800, room));
      snippets.push(`- ${excerpt}${excerpt.length < text.length ? '…' : ''}`);
      used += excerpt.length;
    }
    return {
      kind: 'history',
      text: snippets.length
        ? `较早消息已因上下文窗口限制省略。以下仅恢复了有界的用户背景摘录（用户提供，未独立核验）；未列出的旧消息未参与本轮推理：\n${snippets.join('\n')}`
        : '较早消息已因上下文窗口限制省略，且没有可安全恢复的用户文本；未列出的旧消息未参与本轮推理。',
    };
  }

  private exactHistoryReferenceKeys(text: string): string[] {
    const keys = new Set<string>();
    for (const match of text.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)) keys.add(match[0].toUpperCase());
    for (const match of text.matchAll(/\bB0[A-Z0-9]{8}\b/gi)) keys.add(match[0].toUpperCase());
    for (const match of text.matchAll(/\bSKU\s*[:#=-]?\s*([A-Z0-9][A-Z0-9._/-]{2,63})\b/gi)) keys.add(match[1].toUpperCase());
    return [...keys];
  }

  private async loadOmittedUserHistory(conversationId: string, boundary: Message, currentText: string): Promise<Message[]> {
    // Conversation ownership is checked immediately before this method. Keep
    // both reads conversation-scoped and bounded: first request + nearest
    // omitted user context recover more signal than an unbounded transcript.
    const olderThanBoundary = {
      OR: [
        { createdAt: { lt: boundary.createdAt } },
        { createdAt: boundary.createdAt, id: { lt: boundary.id } },
      ],
    };
    const where = { conversationId, role: 'user', ...olderThanBoundary };
    const [early, recent] = await Promise.all([
      this.prisma.message.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: OMITTED_HISTORY_EARLY_CANDIDATES,
      }),
      this.prisma.message.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: OMITTED_HISTORY_RECENT_CANDIDATES,
      }),
    ]);
    const candidates = new Map<string, Message>();
    for (const message of [...early, ...recent]) candidates.set(message.id, message);
    const references = this.exactHistoryReferenceKeys(currentText);
    const selected = new Map<string, Message>();
    if (early[0]) selected.set(early[0].id, early[0]);
    if (references.length) {
      for (const message of candidates.values()) {
        const content: any = message.content;
        const haystack = (typeof content === 'string' ? content : typeof content?.text === 'string' ? content.text : '').toUpperCase();
        if (references.some((reference) => haystack.includes(reference))) selected.set(message.id, message);
        if (selected.size >= OMITTED_HISTORY_EVIDENCE_LIMIT) break;
      }
    }
    for (const message of recent) {
      if (selected.size >= OMITTED_HISTORY_EVIDENCE_LIMIT) break;
      selected.set(message.id, message);
    }
    return [...selected.values()].sort((a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  /**
   * 把非图片附件(PDF/CSV/TXT/HTML/JSON…)抽成正文文本,拼成一段可注入 LLM 的上下文。
   * 失败/不支持的类型跳过(只 warn)。每个文件截断,避免撑爆上下文。
   */
  private async buildAttachmentContext(
    attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const docs = (attachments ?? []).filter(
      (a) => a.cdnUrl && !/^image\//i.test(a.mimeType) && !/^video\//i.test(a.mimeType),
    );
    if (!docs.length) return [];

    // 支持一次性上传整个文件夹 / 几十份文件：读多份，但用**总字符预算**护住上下文窗口，
    // 按份数均摊每份额度（份数多→每份少），保证再多文件也不撑爆。
    const MAX_DOCS = 40;
    const TOTAL_BUDGET = 160_000; // 跨所有附件的总字符预算
    const picked = docs.slice(0, MAX_DOCS);
    const perFileCap = Math.max(2_000, Math.min(20_000, Math.floor(TOTAL_BUDGET / picked.length)));

    // 并发抽取(各份独立 fetch+解析)，保序，单份失败不影响其余。
    const texts = await this.mapPool(picked, 4, async (a) => {
      try {
        return await this.extractAttachmentText(a, signal);
      } catch {
        signal?.throwIfAborted();
        this.logger.warn(`attachment extract failed (${a.mimeType})`);
        return '[附件读取失败：文件不可用、过大或请求超时，无法获取内容；请勿推测文件内容]';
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
      parts.push(`【当前用户附件: ${name} (${picked[i].mimeType})】\n${slice}${t.length > slice.length ? '\n…(内容已截断)' : ''}`);
    }
    return parts;
  }

  /**
   * 图片附件 → 给 agent 的上下文：自动用 Qwen-VL「看清」每张图（agent 本身看不到图），
   * 把客观产品描述 + source_asset_id 一并喂进去，避免它凭空猜错品类（如把柜子当瑜伽垫）。
   */
  private async buildImageContext(
    attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>,
    signal?: AbortSignal,
  ): Promise<string> {
    const imgs = (attachments ?? [])
      .filter((a) => a.assetId && a.cdnUrl && /^image\//i.test(a.mimeType))
      .slice(0, 3); // 限 3 张，控延迟/成本
    if (!imgs.length) return '';
    const descs = await Promise.all(imgs.map((a) => this.describeImageForGen(a.cdnUrl, signal)));
    signal?.throwIfAborted();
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
  private async describeImageForGen(publicUrl: string, parentSignal?: AbortSignal): Promise<string | null> {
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
        signal: parentSignal ? AbortSignal.any([parentSignal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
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
    const pub = new URL(process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || 'http://localhost:9000');
    const actual = new URL(url);
    const basePath = pub.pathname.replace(/\/+$/, '');
    const prefix = `${basePath}/${process.env.S3_BUCKET || 'linkfox-assets'}/`;
    if (actual.origin !== pub.origin || !actual.pathname.startsWith(prefix) || actual.username || actual.password || actual.search || actual.hash) throw new BadRequestException('附件来源不属于工作空间存储');
    const internal = new URL(process.env.S3_ENDPOINT || pub.href);
    if (!['http:', 'https:'].includes(internal.protocol) || internal.username || internal.password || internal.search || internal.hash) throw new BadRequestException('附件存储配置无效');
    return internal.href.replace(/\/+$/, '') + actual.pathname.slice(basePath.length);
  }

  private async readAttachmentBytes(res: Response, signal: AbortSignal): Promise<Buffer> {
    const length = Number(res.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_ATTACHMENT_BYTES) {
      await res.body?.cancel();
      throw new BadRequestException('文档附件超过 15 MB');
    }
    if (!res.body) throw new BadRequestException('附件内容为空');
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const part = await reader.read();
        signal.throwIfAborted();
        if (part.done) return Buffer.concat(chunks, size);
        size += part.value.byteLength;
        if (size > MAX_ATTACHMENT_BYTES) throw new BadRequestException('文档附件超过 15 MB');
        chunks.push(Buffer.from(part.value));
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  private async extractAttachmentText(a: { cdnUrl: string; mimeType: string }, parentSignal?: AbortSignal): Promise<string> {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    parentSignal?.addEventListener('abort', abort, { once: true });
    if (parentSignal?.aborted) ctrl.abort();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      ctrl.signal.throwIfAborted();
      const res = await fetch(this.toInternalAssetUrl(a.cdnUrl), { signal: ctrl.signal, redirect: 'error' });
      // 不要静默返回空字符串 —— 否则 agent 不知道文件没读到、会照样瞎编。如实告知。
      if (!res.ok) { await res.body?.cancel(); return `[附件读取失败:HTTP ${res.status},无法获取该文件内容]`; }
      const buf = await this.readAttachmentBytes(res, ctrl.signal);
      const mime = (a.mimeType || '').toLowerCase();
      const ext = extOf(a.cdnUrl); // cdnUrl 末段是带原始文件名的 key，扩展名比 MIME 更可靠
      const spreadsheet = spreadsheetFormat(a.cdnUrl, a.cdnUrl, mime);
      const isDocx = /wordprocessingml/.test(mime) || ext === 'docx';
      const isLegacyOffice =
        /msword|ms-powerpoint|presentationml|opendocument\.(text|presentation)/.test(mime) ||
        ['doc', 'ppt', 'pptx', 'odt', 'odp'].includes(ext);

      if (mime.includes('pdf') || ext === 'pdf') {
        const r = extractPdfText(buf);
        return r.text || '[PDF 无可抽取文本，可能是扫描件/图片型]';
      }
      if (spreadsheet === 'unsupported') {
        return `[暂不支持 ${ext || mime} 表格，请转换为 .xlsx 或 CSV 后再上传]`;
      }
      if (spreadsheet === 'xlsx') {
        return await this.extractSpreadsheet(buf);
      }
      if (isDocx) {
        return await this.extractDocx(buf);
      }
      if (isLegacyOffice) {
        return `[该文件为旧版/二进制 Office 格式(${ext || mime})，暂无法自动抽取文本；如需读取内容，请另存为 PDF / xlsx / docx / csv 后再上传]`;
      }
      if (mime.includes('html') || ext === 'html' || ext === 'htm') {
        return extractReadable(buf.toString('utf8')).text;
      }
      // text / csv / tsv / json / markdown / xml / yaml / plain 等纯文本族
      const txt = buf.toString('utf8');
      return txt.length > 2_000_000 ? txt.slice(0, 2_000_000) : txt;
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', abort);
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
    taskId?: string;
    conversationId: string;
    tenantId: string;
    userId: string;
    userText: string;
    connectionId?: string;
    modelId?: string;
    profileId?: string;
    skillKeys?: string[];
    /** Server-only capability restriction. Never accept this from a public DTO. */
    allowedToolNames?: string[];
    interactiveApprovals?: boolean;
    attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>;
  }): Observable<AgentEvent> {
    return new Observable<AgentEvent>((subscriber) => {
      if (this.stopping) { subscriber.error(new ServiceUnavailableException('服务正在停止，请稍后重试')); return; }
      const ctrl = new AbortController();
      const startedAt = performance.now();
      let firstTextRecorded = false;
      let runtimeSub: Subscription | undefined;
      let runTraceId: string | null = null;
      let traceClosed = false;
      let lease: AgentRunHandle | undefined;
      let heartbeatTimer: NodeJS.Timeout | undefined;
      let heartbeatPending: Promise<void> | undefined;
      let leaseFinish: Promise<void> | undefined;
      let leaseLost = false;
      let terminalFlowStarted = false;
      let setupPending = true;
      let persistencePending = false;
      let taskExecution: Awaited<ReturnType<WorkstationProjectsService['startExecution']>> | undefined;
      let taskPersistencePending = false;
      let taskFinalization: Promise<void> | undefined;
      let abortCleanup: Promise<void> | undefined;
      let abortCleanupSettled = false;
      const toolTraceWrites: Promise<unknown>[] = [];
      let maybeStartAbortCleanup = () => {};
      const finishLease = async (status: 'succeeded' | 'failed' | 'canceled') => {
        if (!lease) return;
        if (!leaseFinish) {
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          heartbeatTimer = undefined;
          const pendingRenewal = heartbeatPending;
          leaseFinish = (async () => {
            if (pendingRenewal) await pendingRenewal.catch(() => {});
            await this.runLease.finish(lease!, leaseLost ? 'failed' : status);
          })();
        }
        await leaseFinish;
        // A renewal can fail while the terminal callback awaits it. The failed
        // lease is now durable, but this callback must not publish success or
        // close the observational trace as done.
        if (status === 'succeeded' && leaseLost) throw new ConflictException('agent_run_not_active');
      };
      const finalizeTask = (outcome: Parameters<WorkstationProjectsService['finishExecution']>[1]) => {
        if (!taskExecution || !this.projects) return Promise.resolve();
        if (taskFinalization) return taskFinalization;
        taskPersistencePending = true;
        taskFinalization = this.projects.finishExecution(taskExecution, outcome).catch((error) => { taskFinalization = undefined; throw error; }).finally(() => {
          taskPersistencePending = false;
          maybeStartAbortCleanup();
        });
        return taskFinalization;
      };
      const closeTrace = async (input: Omit<CloseRunInput, 'runTraceId'>) => {
        if (!runTraceId || traceClosed) return;
        traceClosed = true;
        await this.traceRecorder.closeRun({ runTraceId, ...input });
      };
      const closeTraceSafely = async (input: Omit<CloseRunInput, 'runTraceId'>) => {
        try {
          await closeTrace(input);
        } catch {
          this.logger.warn('Agent trace finalization failed');
        }
      };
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
      let abortOutcome: 'failed' | 'canceled' | undefined;
      let abortReason = 'Client disconnected or cancelled';
      let abortError: unknown;
      let turnSettled = false;
      let resolveDrained!: () => void;
      const drained = new Promise<void>((resolve) => { resolveDrained = resolve; });
      const activeTurn: ActiveAgentTurn = { drained, stop: () => {
        beginAbortCleanup('canceled', 'Server shutting down');
        if (!subscriber.closed) subscriber.complete();
      } };
      const maybeReleaseTurn = () => {
        if (turnSettled || setupPending || persistencePending || taskPersistencePending || !terminalFlowStarted ||
          (abortOutcome && !abortCleanupSettled)) return;
        turnSettled = true;
        this.activeTurns.delete(activeTurn);
        resolveDrained();
      };
      const beginAbortCleanup = (
        outcome: 'failed' | 'canceled',
        reason: string,
        error?: unknown,
        force = false,
      ) => {
        // Once normal terminal persistence has started, a downstream SSE close
        // must not turn a committed answer into a cancellation. Lease loss is
        // different: it invalidates every not-yet-committed fenced write.
        if (terminalFlowStarted && !force) return;
        terminalFlowStarted = true;
        abortOutcome = outcome;
        abortReason = reason;
        abortError = error;
        ctrl.abort(error);
        runtimeSub?.unsubscribe();
        maybeStartAbortCleanup();
      };
      maybeStartAbortCleanup = () => {
        if (!abortOutcome || setupPending || persistencePending || taskPersistencePending || abortCleanup) { maybeReleaseTurn(); return; }
        const outcome = abortOutcome;
        const reason = abortReason;
        abortCleanup = (async () => {
          await Promise.allSettled(toolTraceWrites);
          await finalizeTask({
            status: outcome === 'canceled' ? 'canceled' : 'failed',
            error: reason,
          }).catch(() => this.logger.error('Task interruption could not be persisted'));
          try {
            await finishLease(outcome);
          } finally {
            await closeTraceSafely({ status: 'failed', errorReason: reason });
            endSpan(abortError);
          }
        })().catch((error) => {
          if (!isLeaseLoss(error)) this.logger.error('Agent run cleanup failed');
        }).finally(() => {
          abortCleanupSettled = true;
          maybeReleaseTurn();
        });
      };
      const interruptedMessage = '执行已中断；已有外部操作可能已完成，请核对产物后手动重试。';
      const isLeaseLoss = (error: unknown) => leaseLost || (error as Error)?.message === 'agent_run_not_active';
      const loseLease = (error: unknown) => {
        leaseLost = true;
        const interrupted = new ConflictException(interruptedMessage);
        beginAbortCleanup('failed', interrupted.message, error, true);
        if (!subscriber.closed) subscriber.error(interrupted);
      };
      const startHeartbeat = () => {
        heartbeatTimer = setInterval(() => {
          if (!lease || leaseFinish || leaseLost || heartbeatPending) return;
          const handle = lease;
          heartbeatPending = this.runLease.renew(handle).catch((error) => {
            loseLease(error);
          }).finally(() => { heartbeatPending = undefined; });
        }, AGENT_RUN_HEARTBEAT_MS);
        heartbeatTimer.unref();
      };
      // Register before the first asynchronous read, including preparation
      // that has not yet acquired a durable run lease.
      this.activeTurns.add(activeTurn);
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
          terminalFlowStarted = true;
          subscriber.complete();
          endSpan();
          return;
        }
        const safeText = this.safety.redact(opts.userText);

        const conv = await this.prisma.conversation.findUnique({ where: { id: opts.conversationId } });
        if (ctrl.signal.aborted) return;
        if (!conv || conv.tenantId !== opts.tenantId || conv.userId !== opts.userId) throw new NotFoundException('conversation not found');
        const run = await this.runLease.acquire({
          tenantId: opts.tenantId,
          userId: opts.userId,
          conversationId: opts.conversationId,
        });
        lease = run;
        if (ctrl.signal.aborted) return;
        startHeartbeat();
        if (opts.taskId) {
          if (!this.projects || !opts.connectionId) throw new BadRequestException('项目任务必须使用已连接的真实模型');
          taskExecution = await this.projects.startExecution(opts.tenantId, opts.userId, opts.taskId, opts.conversationId, run.agentRunId);
          if (ctrl.signal.aborted) return;
        }
        const attachmentMap = new Map((taskExecution?.attachments ?? []).map((attachment) => [attachment.assetId, attachment]));
        for (const attachment of opts.attachments ?? []) attachmentMap.set(attachment.assetId, attachment);
        // Preserve duplicate detection for explicit chat input; project references
        // can safely overlap the same uploaded file selected in the composer.
        this.attachmentIds(opts.attachments);
        const attachments = await this.resolveAttachments(opts.tenantId, [...attachmentMap.values()]);
        if (ctrl.signal.aborted) return;

        // 1. 持久化用户消息（PII 已脱敏）
        const currentMessage = await this.runLease.withFence(run, (db) => this.appendUserMessage(opts.conversationId, {
            text: safeText,
            originalLength: opts.userText.length,
            piiHits: verdict.hits.filter(h => h.kind.startsWith('pii_')).length,
            attachments: attachments.length ? attachments : undefined,
            profileId: opts.profileId ?? 'general',
            skillKeys: opts.skillKeys ?? [],
            ...(opts.taskId ? { taskId: opts.taskId } : {}),
          }, db));
        if (ctrl.signal.aborted) return;

        // Title and history are independent after the user message is committed.
        // Settle both before releasing the run lock even if either DB call fails.
        const [historyResult, titleResult] = await Promise.allSettled([
          this.prisma.message.findMany({
            where: { conversationId: opts.conversationId, id: { not: currentMessage.id } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            // One extra row is a bounded truncation sentinel. The current
            // message is appended explicitly below, so it cannot disappear or
            // be replayed twice when timestamps tie.
            take: HISTORY_MESSAGE_LIMIT,
          }),
          (!conv.title || conv.title === '新对话') && opts.userText
            ? this.runLease.withFence(run, (db) => db.conversation.update({
                where: { id: opts.conversationId },
                data: { title: safeText.slice(0, 24) },
              }))
            : Promise.resolve(),
        ]);
        if (historyResult.status === 'rejected') throw historyResult.reason;
        if (titleResult.status === 'rejected') throw titleResult.reason;
        if (ctrl.signal.aborted) return;

        const previousDesc = historyResult.value;
        const historyTruncated = previousDesc.length >= HISTORY_MESSAGE_LIMIT;
        const previousRows = previousDesc.slice(0, HISTORY_MESSAGE_LIMIT - 1).reverse();
        const boundary = previousRows[0];
        // Older context recovery and current document extraction do independent
        // I/O. Wait for both before releasing the run lock on failure.
        const [omittedResult, attachmentResult] = await Promise.allSettled([
          historyTruncated && boundary
            ? this.loadOmittedUserHistory(opts.conversationId, boundary, safeText)
            : Promise.resolve([] as Message[]),
          this.buildAttachmentContext(attachments, ctrl.signal),
        ]);
        if (attachmentResult.status === 'rejected') throw attachmentResult.reason;
        const omittedRows = omittedResult.status === 'fulfilled' ? omittedResult.value : [];
        if (omittedResult.status === 'rejected') {
          // Optional recall must not block a new turn. Do not log the raw DB
          // error: driver messages can contain SQL fragments or deployment data.
          this.logger.warn('bounded omitted-history recall unavailable; continuing with recent history');
        }
        const turnHistory = this.buildTurnHistory(previousRows);
        turnHistory.push({
          role: 'user',
          content: safeText,
          attachments: attachments.length ? attachments : undefined,
          sourceId: currentMessage.id,
        });
        const contextEvidence: ContextEvidence[] = [];
        if (taskExecution?.context) contextEvidence.push({
          kind: 'task',
          text: taskExecution.context,
          ...(taskExecution.routingHint ? { routingHint: taskExecution.routingHint } : {}),
        });
        if (historyTruncated) contextEvidence.push(this.omittedHistoryEvidence(omittedRows));
        contextEvidence.push(...this.historicalArtifactEvidence([...omittedRows, ...previousRows]));

        // 2b. 文件附件(PDF/CSV/TXT/HTML 等非图片) → 每份独立 evidence。
        //     运行时可按预算逐份裁剪；持久化消息和当前 user 原话保持不变。
        const attachmentContexts = attachmentResult.value;
        if (ctrl.signal.aborted) return;
        for (const text of attachmentContexts) contextEvidence.push({ kind: 'attachment', text });

        // 2c. 图片附件 → 自动用 Qwen-VL「看清」产品 + 暴露 asset_id，作为独立 image evidence。
        const imageNote = opts.connectionId ? '' : await this.buildImageContext(attachments, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (imageNote) contextEvidence.push({ kind: 'image', text: imageNote });

        // 3. 执行 agent runtime
        runTraceId = await this.traceRecorder.openRun({
          tenantId: opts.tenantId,
          conversationId: opts.conversationId,
          model: opts.connectionId ? opts.modelId ?? 'model-gateway' : this.runtime.name,
        });
        if (ctrl.signal.aborted) {
          await closeTrace({ status: 'failed', errorReason: abortReason });
          return;
        }
        const spanIdByToolUseId = new Map<string, Promise<string | null>>();

        let assistantText = '';
        let runtimeFailed = false;
        let runtimeFailureReason: string | undefined;
        let realModelResolved = false;
        const toolResults: any[] = [];
        const toolNames = new Map<string, string>();
        // Aggregate billing across all turns in this converse() call. The runtime
        // can emit multiple billing_charged events (one per LLM turn / tool loop),
        // but the Message row only stores totals — sum tokens, credits, keep last balance.
        let totalTokensIn = 0;
        let totalTokensOut = 0;
        let totalCostCredits = 0;
        let lastBalanceAfter: number | null = null;

        const runtimeRequest: AgentTurnRequest & { contextEvidence?: ContextEvidence[] } = {
          conversationId: opts.conversationId,
          tenantId: opts.tenantId,
          userId: opts.userId,
          history: turnHistory,
          contextEvidence: contextEvidence.length ? contextEvidence : undefined,
          ...(historyTruncated ? { historyTruncated: true } : {}),
          connectionId: opts.connectionId,
          modelId: opts.modelId,
          profileId: opts.profileId,
          skillKeys: opts.skillKeys,
          allowedToolNames: opts.allowedToolNames ? [...opts.allowedToolNames] : undefined,
          interactiveApprovals: opts.interactiveApprovals,
          agentRunId: run.agentRunId,
          assertRunActive: () => this.runLease.withFence(run, async () => {}),
          onHarnessEvent: (event) => {
            if (spanEnded) return;
            const { type, ...attributes } = event;
            span.addEvent(`agent.harness.${type}`, attributes);
          },
          signal: ctrl.signal,
        };
        await this.runLease.withFence(run, async () => {});
        const inner = this.runtime.converse(runtimeRequest);

        if (ctrl.signal.aborted) return;
        span.setAttribute('neptune.agent.prepare_ms', Math.round(performance.now() - startedAt));
        let actualModel = this.runtime.name;
        let modelLabel: string | undefined;
        runtimeSub = inner.subscribe({
          next: (event) => {
            if (ctrl.signal.aborted) return;
            if (event.type === 'done') return; // Publish only after persistence completes.
            if (event.type === 'context_window') {
              // Each runtime loop may emit a new projection. setAttribute
              // overwrites the prior value, leaving the last window on the span.
              span.setAttribute('neptune.context.estimated_input_tokens', event.estimatedInputTokens);
              span.setAttribute('neptune.context.input_limit_tokens', event.inputLimitTokens);
              span.setAttribute('neptune.context.omitted_turns', event.omittedTurns);
              span.setAttribute('neptune.context.history_truncated', event.historyTruncated === true);
              span.setAttribute('neptune.context.compacted_tool_results', event.compactedToolResults);
              span.setAttribute('neptune.context.omitted_evidence', event.omittedEvidence);
            }
            if (event.type === 'message_complete' && ['error', 'max_steps', 'rejected'].includes(event.stopReason)) {
              runtimeFailed = true;
              runtimeFailureReason = event.stopReason === 'max_steps'
                ? '达到执行步数上限，任务尚未完成'
                : event.stopReason === 'rejected'
                  ? '模型或工具请求被拒绝，任务尚未完成'
                  : '模型未成功完成本次任务';
            }
            if (event.type === 'model_resolved') {
              if (opts.connectionId && event.connectionId === opts.connectionId && ['openai_chat_completions', 'openai_responses', 'anthropic_messages', 'anthropic'].includes(event.protocol)) realModelResolved = true;
              actualModel = event.modelId;
              modelLabel = `${event.connectionName} / ${event.modelId}`;
              if (runTraceId) toolTraceWrites.push(this.prisma.agentRunTrace.update({ where: { id: runTraceId }, data: { model: event.modelId } }).catch(() => {}));
            }
            if (event.type === 'model_usage') {
              totalTokensIn = gatewayTokenCount(totalTokensIn + gatewayTokenCount(event.tokensIn));
              totalTokensOut = gatewayTokenCount(totalTokensOut + gatewayTokenCount(event.tokensOut));
            }
            // The live chat replaces this draft. History and project delivery must
            // expose the same answer, while tool traces and usage cover every pass.
            if (event.type === 'message_revise') assistantText = '';
            if (event.type === 'text_delta') {
              if (!firstTextRecorded && event.delta) {
                firstTextRecorded = true;
                span.setAttribute('neptune.agent.first_text_ms', Math.round(performance.now() - startedAt));
              }
              assistantText += event.delta;
            }
            if (event.type === 'billing_charged') {
              totalTokensIn += event.tokensIn ?? 0;
              totalTokensOut += event.tokensOut ?? 0;
              totalCostCredits += event.credits ?? 0;
              lastBalanceAfter = event.balanceAfter;
            }
            if (event.type === 'tool_use_start') {
              toolNames.set(event.toolUseId, event.name);
              if (runTraceId) {
                const pendingSpan = this.traceRecorder.recordToolStart({
                    tenantId: opts.tenantId,
                    runTraceId,
                    toolName: event.name,
                    input: (event as any).input,
                  }).catch(() => null);
                spanIdByToolUseId.set(event.toolUseId, pendingSpan);
                toolTraceWrites.push(pendingSpan);
              }
            }
            if (event.type === 'tool_result') {
              toolResults.push({ ...event, name: toolNames.get(event.toolUseId) });
              const pendingSpan = spanIdByToolUseId.get(event.toolUseId);
              if (pendingSpan) {
                toolTraceWrites.push(pendingSpan.then((spanId) => spanId ? this.traceRecorder.recordToolEnd({
                  spanId, status: event.output?.completed === false ? 'error' : 'ok', output: event.output,
                  errorMessage: event.output?.completed === false ? 'Subtask did not complete' : undefined,
                }) : undefined).catch(() => {}));
              }
            }
            if (event.type === 'tool_error' && event.toolUseId) {
              toolResults.push({ ...event, name: toolNames.get(event.toolUseId), output: { error: event.error }, failed: true });
              const pendingSpan = spanIdByToolUseId.get(event.toolUseId);
              if (pendingSpan) toolTraceWrites.push(pendingSpan.then((spanId) => spanId ? this.traceRecorder.recordToolEnd({ spanId, status: 'error', errorMessage: event.error }) : undefined).catch(() => {}));
            }
            subscriber.next(event);
          },
          error: (err) => {
            if (abortOutcome || leaseLost) return;
            terminalFlowStarted = true;
            persistencePending = true;
            endSpan(err);
            // 不要让前端卡死在"生成中…"：发一条可见错误 + 正常 done 收尾（而不是 subscriber.error，
            // 后者会让 SSE 直接断开、前端永远等不到 done → 输入框一直禁用）。
            const failure = `⚠️ 出错了：${err?.message ?? '请求处理失败'}，请重试。`;
            try {
              subscriber.next({
                type: 'text_delta',
                delta: (assistantText ? '\n\n' : '') + failure,
              } as any);
              subscriber.next({ type: 'message_complete', stopReason: 'error' } as any);
            } catch {
              /* ignore */
            }
            // Keep failures visible in history so retries have their full context.
            void (async () => {
              try {
                await Promise.allSettled(toolTraceWrites);
                await this.runLease.withFence(run, async (db) => {
                  await this.appendAssistantMessage(opts.conversationId, {
                    text: stripInternalScaffolding(assistantText + '\n\n' + failure), toolResults, modelLabel,
                    connectionId: opts.connectionId, failed: true,
                    ...(opts.connectionId ? { usageCostKnown: false } : {}),
                  }, actualModel, { tokensIn: totalTokensIn || undefined, tokensOut: totalTokensOut || undefined, costCredits: totalCostCredits || undefined }, db);
                  await db.conversation.update({ where: { id: opts.conversationId }, data: { lastMessageAt: new Date() } });
                });
                await finalizeTask({ status: 'failed', error: err?.message ?? '模型执行失败' });
                await finishLease('failed');
                await closeTraceSafely({ status: 'failed', errorReason: err?.message ?? String(err), totalTokensIn, totalTokensOut });
                if (!subscriber.closed) {
                  subscriber.next({ type: 'done', conversationId: opts.conversationId });
                  subscriber.complete();
                }
              } catch (error) {
                if (isLeaseLoss(error)) {
                  loseLease(error);
                  return;
                }
                await finalizeTask({ status: 'failed', error: '模型执行失败，且回复记录未保存' }).catch(() => {});
                try {
                  await finishLease('failed');
                } catch (finishError) {
                  if (isLeaseLoss(finishError)) {
                    loseLease(finishError);
                    return;
                  }
                }
                await closeTraceSafely({ status: 'failed', errorReason: (error as Error)?.message ?? String(error) });
                if (!subscriber.closed) subscriber.error(new Error('请求失败，且错误记录保存失败，请刷新对话检查后重试'));
              } finally {
                persistencePending = false;
                maybeStartAbortCleanup();
              }
            })();
          },
          complete: async () => {
            if (abortOutcome || leaseLost) return;
            terminalFlowStarted = true;
            persistencePending = true;
            const turnFailed = runtimeFailed || !!(taskExecution && !realModelResolved);
            const turnFailureReason = runtimeFailed
              ? runtimeFailureReason
              : taskExecution && !realModelResolved
                ? '未验证到真实模型连接，演示回复不能作为任务交付'
                : undefined;
            try {
              await Promise.allSettled(toolTraceWrites);
              // Persist before publishing done so a reload sees the completed reply.
              const savedMessage = await this.runLease.withFence(run, async (db) => {
                const message = await this.appendAssistantMessage(
                  opts.conversationId,
                  { text: stripInternalScaffolding(assistantText), toolResults, balanceAfter: lastBalanceAfter, modelLabel, connectionId: opts.connectionId, ...(turnFailed ? { failed: true } : {}), ...(opts.connectionId ? { usageCostKnown: false } : {}) },
                  actualModel,
                  {
                    tokensIn: totalTokensIn || undefined,
                    tokensOut: totalTokensOut || undefined,
                    costCredits: totalCostCredits || undefined,
                  },
                  db,
                );
                await db.conversation.update({
                  where: { id: opts.conversationId },
                  data: { lastMessageAt: new Date() },
                });
                return message;
              });
              if (taskExecution && this.projects && !runtimeFailed && realModelResolved) {
                for (const result of toolResults) {
                  const assetIds = result.artifacts?.filter((artifact: { kind?: string; id?: string }) => artifact.kind === 'image' && typeof artifact.id === 'string').map((artifact: { id: string }) => artifact.id) ?? [];
                  if (assetIds.length && typeof result.output?.job_id === 'string') await this.projects.attachGeneratedAssets({ tenantId: opts.tenantId, userId: opts.userId, taskId: taskExecution.taskId, sourceJobId: result.output.job_id, assetIds });
                }
              }
              await finalizeTask(turnFailed
                ? { status: 'failed', error: turnFailureReason }
                : { status: 'review', text: stripInternalScaffolding(assistantText), sourceMessageId: savedMessage.id });
              await finishLease(turnFailed ? 'failed' : 'succeeded');
              await closeTraceSafely(turnFailed
                ? { status: 'failed', errorReason: turnFailureReason, totalTokensIn, totalTokensOut }
                : { status: 'done', totalTokensIn, totalTokensOut });
              span.setAttribute('neptune.output.chars', assistantText.length);
              span.setAttribute('neptune.tool_calls', toolResults.length);
              endSpan();
              if (!subscriber.closed) {
                subscriber.next({ type: 'done', conversationId: opts.conversationId });
                subscriber.complete();
              }
            } catch (error) {
              if (isLeaseLoss(error)) {
                loseLease(error);
                return;
              }
              endSpan(error);
              await finalizeTask({ status: 'failed', error: '回复保存或任务交付失败' }).catch(() => {});
              try {
                await finishLease('failed');
              } catch (finishError) {
                if (isLeaseLoss(finishError)) {
                  loseLease(finishError);
                  return;
                }
              }
              await closeTraceSafely({ status: 'failed', errorReason: (error as Error)?.message ?? String(error) });
              if (!subscriber.closed) subscriber.error(new Error('回复已生成，但保存失败，请刷新对话检查后重试'));
            } finally {
              persistencePending = false;
              maybeStartAbortCleanup();
            }
          },
        });
      })().catch(async (err) => {
        if (abortOutcome || leaseLost) return;
        if (isLeaseLoss(err)) {
          loseLease(err);
          return;
        }
        terminalFlowStarted = true;
        endSpan(err);
        await finalizeTask({ status: 'failed', error: err?.message ?? '任务准备失败' }).catch(() => {});
        try {
          await finishLease('failed');
        } catch (finishError) {
          if (isLeaseLoss(finishError)) {
            loseLease(finishError);
            return;
          }
        }
        await closeTraceSafely({ status: 'failed', errorReason: err?.message ?? String(err) });
        if (!subscriber.closed) subscriber.error(err);
      }).finally(() => {
        setupPending = false;
        maybeStartAbortCleanup();
      });
      return () => {
        if (!terminalFlowStarted) {
          beginAbortCleanup('canceled', 'Client disconnected or cancelled');
        } else {
          ctrl.abort();
          runtimeSub?.unsubscribe();
        }
      };
    });
  }
}
