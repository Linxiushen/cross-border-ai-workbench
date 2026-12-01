import { Injectable, Logger, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { JobQueueService } from '../queue/job-queue.service';
import { RagService } from '../rag/rag.service';
import { StorageService } from '../storage/storage.service';
import { extractReadable } from './html-readability';
import { extractPdfText } from './pdf-extractor';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { readResponseBytes, requestPublicHttp } from '../../common/public-http';
import type { IngestionJobStatus } from '@prisma/client';

const QUEUE_NAME = 'document-ingestion';
const MAX_BYTES = 25 * 1024 * 1024; // 25MB
const FETCH_TIMEOUT_MS = 30_000;
const INGESTION_TIMEOUT_MS = 5 * 60_000;
type IngestionAttempt = { id: string; tenantId: string; attempt: number };

interface IngestionJobPayload {
  jobId: string;
  source: 'pdf_upload' | 'url' | 'html_paste' | 'docx_upload';
  uri?: string;       // S3 key 或 URL
  tenantId: string;
  userId?: string;
  title?: string;
  tags?: string[];
  // 当 source=html_paste 时直接带文本
  rawText?: string;
}

/**
 * Ingestion service —— 异步把 PDF / URL / HTML 抽取成文本后入 RAG 知识库.
 *
 * 流程:
 *   1. createJob() 写 IngestionJob 行 + enqueue job_queue
 *   2. Worker pull → 状态从 queued → fetching → parsing → chunking → embedding → done
 *   3. 完成后 resultDocId 指向新建的 KnowledgeDoc
 *   4. 失败把 errorMessage 写回，job_queue 自动 exp backoff retry
 *
 * 支持 source:
 *   - url: HTTP GET 拉网页 → readability → 文本
 *   - pdf_upload: S3 key → 下载 buffer → pdf 抽文
 *   - html_paste: 直接传 raw HTML → readability
 *   - docx_upload: 暂未实现（生产用 docx4js）
 */
@Injectable()
export class IngestionService implements OnModuleInit {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueueService,
    private readonly rag: RagService,
    private readonly storage: StorageService,
    private readonly http: GatewayHttpService,
  ) {}

  onModuleInit() {
    this.queue.registerWorker(QUEUE_NAME, this.handleJob.bind(this), { pollMs: 2000, batchSize: 2 });
  }

  // ─── Public API ───

  async createJob(input: {
    tenantId: string;
    userId?: string;
    source: 'pdf_upload' | 'url' | 'html_paste' | 'docx_upload';
    uri?: string;
    rawText?: string;
    title?: string;
    tags?: string[];
  }): Promise<{ jobId: string }> {
    if (!['url', 'html_paste', 'pdf_upload'].includes(input.source)) throw new BadRequestException('unsupported ingestion source; DOCX ingestion is not available');
    if (input.uri !== undefined && (typeof input.uri !== 'string' || !input.uri || input.uri.length > 4096)) throw new BadRequestException('invalid ingestion URI');
    if (input.title !== undefined && (typeof input.title !== 'string' || input.title.length > 200)) throw new BadRequestException('title must be at most 200 characters');
    if (input.tags !== undefined && (!Array.isArray(input.tags) || input.tags.length > 32 || input.tags.some(tag => typeof tag !== 'string' || !tag || tag.length > 64))) throw new BadRequestException('invalid ingestion tags');
    if (input.rawText !== undefined && (typeof input.rawText !== 'string' || Buffer.byteLength(input.rawText) > 2 * 1024 * 1024)) throw new BadRequestException('pasted HTML exceeds the 2 MB limit');
    if (input.source === 'url' && !input.uri) throw new BadRequestException('uri required for url ingestion');
    if (input.source === 'html_paste' && !input.rawText) throw new BadRequestException('rawText required for html_paste');
    if (input.source === 'pdf_upload' && !input.uri) throw new BadRequestException('uri (S3 key) required for pdf_upload');
    if (input.source === 'url') this.validatePublicUrl(input.uri!);
    if (input.source === 'pdf_upload') await this.ownedPdf(input.tenantId, input.uri!);

    return this.prisma.$transaction(async tx => {
    const job = await tx.ingestionJob.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId ?? null,
        source: input.source,
        uri: input.uri ?? null,
        title: input.title ?? null,
        tags: input.tags ?? [],
        status: 'queued',
      },
    });

    await tx.jobQueueItem.create({ data: {
      queue: QUEUE_NAME,
      payload: {
        jobId: job.id,
        source: input.source,
        uri: input.uri,
        tenantId: input.tenantId,
        userId: input.userId,
        title: input.title,
        tags: input.tags,
        rawText: input.rawText,
      },
      maxAttempts: 3, priority: 50, runAt: new Date(),
    } });

    return { jobId: job.id };
    });
  }

  async getJob(tenantId: string, jobId: string) {
    const job = await this.prisma.ingestionJob.findUnique({ where: { id: jobId } });
    if (!job || job.tenantId !== tenantId) throw new NotFoundException();
    return job;
  }

  async listJobs(tenantId: string, limit = 50) {
    return this.prisma.ingestionJob.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 50,
    });
  }

  // ─── Worker handler ───

  private async handleJob(payload: IngestionJobPayload, delivery?: { attempts: number }): Promise<void> {
    const job = await this.prisma.ingestionJob.findFirst({ where: { id: payload.jobId, tenantId: payload.tenantId } });
    if (!job || job.status === 'done' || job.resultDocId) return;
    if (job.source !== payload.source || job.uri !== (payload.uri ?? null) || job.userId !== (payload.userId ?? null)) throw new Error('Ingestion job ownership or source mismatch');
    const attempt = delivery?.attempts ?? job.attempt + 1;
    if (!Number.isInteger(attempt) || attempt < 1) throw new Error('Invalid ingestion attempt');
    const scope: IngestionAttempt = { id: job.id, tenantId: job.tenantId, attempt };
    const claimed = await this.prisma.ingestionJob.updateMany({
      where: { id: job.id, tenantId: job.tenantId, attempt: { lt: attempt }, status: { not: 'done' }, resultDocId: null },
      data: { attempt, status: 'fetching', progressPct: 5, progressPhase: 'starting', startedAt: new Date(), finishedAt: null, errorMessage: null },
    });
    if (claimed.count !== 1) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('Document ingestion timed out')), INGESTION_TIMEOUT_MS);
    const phase = (status: IngestionJobStatus, pct: number, detail: string) => this.markPhase(scope, status, pct, detail);
    let text = '';
    let title = job.title ?? null;

    try {
      if (payload.source === 'html_paste' && payload.rawText) {
        if (Buffer.byteLength(payload.rawText) > 2 * 1024 * 1024) throw new BadRequestException('pasted HTML exceeds the 2 MB limit');
        const r = extractReadable(payload.rawText);
        text = r.text;
        if (!title) title = r.title ?? 'pasted HTML';
      } else if (payload.source === 'url' && payload.uri) {
        await phase('fetching', 20, 'downloading public page');
        const r = await this.fetchUrl(payload.uri, ctrl.signal);
        const extracted = extractReadable(r);
        text = extracted.text;
        if (!title) title = extracted.title ?? payload.uri;
      } else if (payload.source === 'pdf_upload' && payload.uri) {
        await phase('fetching', 20, 'downloading from S3');
        const buf = await this.fetchS3Object(payload.tenantId, payload.uri, ctrl.signal);
        await phase('parsing', 40, `parsing PDF (${buf.length} bytes)`);
        const r = extractPdfText(buf);
        text = r.text;
        if (!title) title = `PDF (${r.pageCount} pages)`;
        if (r.warnings.length) this.logger.warn(`PDF warnings: ${r.warnings.join('; ')}`);
      } else {
        throw new Error(`unsupported source: ${payload.source}`);
      }

      if (!text || text.length < 50) {
        throw new Error('extracted text too short (<50 chars) — file may be image-based or empty');
      }

      ctrl.signal.throwIfAborted();
      await phase('chunking', 70, `extracted ${text.length} chars`);
      await phase('embedding', 80, 'computing embeddings');

      // ingest 走 RagService —— 它会切块 + embed
      const ingested = await this.rag.ingest({
        tenantId: payload.tenantId,
        userId: payload.userId,
        title: title ?? 'Untitled',
        text,
        source: payload.source,
        uri: payload.uri,
        tags: job.tags,
        docId: job.id,
        signal: ctrl.signal,
      });

      ctrl.signal.throwIfAborted();
      await this.prisma.ingestionJob.updateMany({
        where: scope,
        data: {
          status: 'done',
          progressPct: 100,
          progressPhase: `ingested ${ingested.chunkCount} chunks`,
          resultDocId: ingested.docId,
          finishedAt: new Date(),
          bytesProcessed: BigInt(Buffer.byteLength(text)),
          errorMessage: null,
        },
      });
      this.logger.log(`ingestion done job=${payload.jobId} doc=${ingested.docId} chunks=${ingested.chunkCount}`);
    } catch (e: any) {
      const message = e instanceof BadRequestException ? e.message.slice(0, 500) : 'Document ingestion failed; check source access, supported text format and size limits';
      await this.prisma.ingestionJob.updateMany({
        where: { ...scope, status: { not: 'done' } },
        data: { status: 'failed', errorMessage: message, finishedAt: new Date() },
      });
      throw new Error(message); // Safe diagnostic for durable queue retry.
    } finally { clearTimeout(timer); }
  }

  private async markPhase(scope: IngestionAttempt, status: IngestionJobStatus, pct: number, detail: string) {
    const result = await this.prisma.ingestionJob.updateMany({
      where: { ...scope, status: { not: 'done' } },
      data: { status, progressPct: pct, progressPhase: detail },
    });
    if (result.count !== 1) throw new Error('Ingestion attempt is no longer current');
  }

  /** URL fetch with SSRF protection + size limit */
  private async fetchUrl(url: string, parentSignal?: AbortSignal): Promise<string> {
    this.validatePublicUrl(url);
    const ctrl = new AbortController();
    const signal = parentSignal ? AbortSignal.any([ctrl.signal, parentSignal]) : ctrl.signal;
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await requestPublicHttp(this.http, url, {
        headers: { 'User-Agent': 'Neptune-Ingestion/1.0' },
        signal, timeoutMs: FETCH_TIMEOUT_MS, maxResponseBytes: MAX_BYTES, maxRedirects: 3,
      });
      if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`Page returned HTTP ${res.status}`); }
      return (await readResponseBytes(res, MAX_BYTES, signal)).toString('utf8');
    } finally {
      clearTimeout(timer);
    }
  }

  private validatePublicUrl(raw: string): void {
    let url: URL;
    try { url = new URL(raw); } catch { throw new BadRequestException('invalid public page URL'); }
    if (url.username || url.password || url.hash || ['localhost', 'localhost.localdomain'].includes(url.hostname.toLowerCase())) throw new BadRequestException('invalid public page URL');
    this.http.validateUrl(`${url.origin}${url.pathname}`, true);
  }

  private async ownedPdf(tenantId: string, uri: string): Promise<string> {
    const storageUrl = uri.startsWith('s3://') ? uri : `s3://${this.storage.bucket}/${uri}`;
    const asset = await this.prisma.asset.findFirst({ where: {
      tenantId, kind: 'upload', mimeType: 'application/pdf', moderationStatus: 'passed',
      OR: [{ storageUrl }, { cdnUrl: uri }],
    } });
    if (!asset) throw new NotFoundException('Upload and confirm a PDF asset in the current workspace first');
    const prefix = `s3://${this.storage.bucket}/`;
    if (!asset.storageUrl.startsWith(prefix)) throw new BadRequestException('PDF storage location is invalid');
    const key = asset.storageUrl.slice(prefix.length);
    if (!key.startsWith(`upload/${tenantId}/`) || key.includes('..') || !asset.sizeBytes || asset.sizeBytes > BigInt(MAX_BYTES)) throw new BadRequestException('PDF exceeds allowed storage or size limits');
    return key;
  }

  private async fetchS3Object(tenantId: string, uri: string, parentSignal?: AbortSignal): Promise<Buffer> {
    const key = await this.ownedPdf(tenantId, uri);
    const ctrl = new AbortController();
    const signal = parentSignal ? AbortSignal.any([ctrl.signal, parentSignal]) : ctrl.signal;
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const result = await this.storage.readObject(key, { maxBytes: MAX_BYTES, signal });
      if (result.contentType?.split(';')[0].trim().toLowerCase() !== 'application/pdf' || !result.body.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new BadRequestException('Stored file is not a PDF');
      return result.body;
    } finally {
      clearTimeout(timer);
    }
  }
}
