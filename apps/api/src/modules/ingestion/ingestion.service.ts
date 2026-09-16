import { Injectable, Logger, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { JobQueueService } from '../queue/job-queue.service';
import { RagService } from '../rag/rag.service';
import { StorageService } from '../storage/storage.service';
import { extractReadable } from './html-readability';
import { extractPdfText } from './pdf-extractor';

const QUEUE_NAME = 'document-ingestion';
const MAX_BYTES = 25 * 1024 * 1024; // 25MB
const FETCH_TIMEOUT_MS = 30_000;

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
    if (input.source === 'url' && !input.uri) throw new BadRequestException('uri required for url ingestion');
    if (input.source === 'html_paste' && !input.rawText) throw new BadRequestException('rawText required for html_paste');
    if (input.source === 'pdf_upload' && !input.uri) throw new BadRequestException('uri (S3 key) required for pdf_upload');

    const job = await this.prisma.ingestionJob.create({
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

    await this.queue.enqueue(
      QUEUE_NAME,
      {
        jobId: job.id,
        source: input.source,
        uri: input.uri,
        tenantId: input.tenantId,
        userId: input.userId,
        title: input.title,
        tags: input.tags,
        rawText: input.rawText,
      } satisfies IngestionJobPayload,
      { maxAttempts: 3, priority: 50 },
    );

    return { jobId: job.id };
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
      take: Math.min(limit, 200),
    });
  }

  // ─── Worker handler ───

  private async handleJob(payload: IngestionJobPayload): Promise<void> {
    await this.markPhase(payload.jobId, 'fetching', 5, 'starting');
    let text = '';
    let title = payload.title ?? null;

    try {
      if (payload.source === 'html_paste' && payload.rawText) {
        const r = extractReadable(payload.rawText);
        text = r.text;
        if (!title) title = r.title ?? 'pasted HTML';
      } else if (payload.source === 'url' && payload.uri) {
        const r = await this.fetchUrl(payload.uri, payload.jobId);
        const extracted = extractReadable(r);
        text = extracted.text;
        if (!title) title = extracted.title ?? payload.uri;
      } else if (payload.source === 'pdf_upload' && payload.uri) {
        // 生产: 从 S3 拉 buffer；这里给 placeholder（实际 S3 client 用现有 StorageModule）
        await this.markPhase(payload.jobId, 'fetching', 20, 'downloading from S3');
        const buf = await this.fetchS3Object(payload.uri);
        await this.markPhase(payload.jobId, 'parsing', 40, `parsing PDF (${buf.length} bytes)`);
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

      await this.markPhase(payload.jobId, 'chunking', 70, `extracted ${text.length} chars`);
      await this.markPhase(payload.jobId, 'embedding', 80, 'computing embeddings');

      // ingest 走 RagService —— 它会切块 + embed
      const ingested = await this.rag.ingest({
        tenantId: payload.tenantId,
        userId: payload.userId,
        title: title ?? 'Untitled',
        text,
        source: payload.source,
        uri: payload.uri,
        tags: payload.tags,
      });

      await this.prisma.ingestionJob.update({
        where: { id: payload.jobId },
        data: {
          status: 'done',
          progressPct: 100,
          progressPhase: `ingested ${ingested.chunkCount} chunks`,
          resultDocId: ingested.docId,
          finishedAt: new Date(),
          bytesProcessed: BigInt(text.length),
        },
      });
      this.logger.log(`ingestion done job=${payload.jobId} doc=${ingested.docId} chunks=${ingested.chunkCount}`);
    } catch (e: any) {
      await this.prisma.ingestionJob.update({
        where: { id: payload.jobId },
        data: { status: 'failed', errorMessage: e.message?.slice(0, 2000) ?? String(e), finishedAt: new Date() },
      });
      throw e; // 让 job_queue 走 retry
    }
  }

  private async markPhase(jobId: string, status: any, pct: number, detail: string) {
    await this.prisma.ingestionJob.update({
      where: { id: jobId },
      data: { status, progressPct: pct, progressPhase: detail, startedAt: { set: new Date() } as any },
    }).catch(() => {});
  }

  /** URL fetch with SSRF protection + size limit */
  private async fetchUrl(url: string, jobId: string): Promise<string> {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error(`unsupported scheme: ${u.protocol}`);
    }
    // SSRF block internal hosts
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || /^(127|10|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host)) {
      throw new Error(`URL points to internal address: ${host}`);
    }

    await this.markPhase(jobId, 'fetching', 20, `GET ${url}`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Neptune-Ingestion/1.0' },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
      const cl = res.headers.get('content-length');
      if (cl && parseInt(cl, 10) > MAX_BYTES) throw new Error(`response too large (${cl} bytes > ${MAX_BYTES})`);
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error(`response too large (${text.length} bytes > ${MAX_BYTES})`);
      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * S3 object fetch —— 走 StorageService(S3/MinIO)。
   *   - uri 已是 http(s) → 直接当 presigned URL 拉取
   *   - 否则按 S3 key 处理:用 StorageService 签发只读 URL 再拉取(无需把整个 SDK stream 拽进来)
   * 带大小上限(先看 content-length,再兜底校验已读字节数)。
   */
  private async fetchS3Object(uri: string): Promise<Buffer> {
    let url = uri;
    if (!/^https?:\/\//.test(uri)) {
      url = await this.storage.createReadUrl(uri); // S3 key → 只读签名 URL
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`S3 fetch failed: HTTP ${res.status}`);
      const cl = res.headers.get('content-length');
      if (cl && parseInt(cl, 10) > MAX_BYTES) throw new Error(`PDF too large (${cl} bytes > ${MAX_BYTES})`);
      const ab = await res.arrayBuffer();
      if (ab.byteLength > MAX_BYTES) throw new Error(`PDF too large (${ab.byteLength} bytes)`);
      return Buffer.from(ab);
    } finally {
      clearTimeout(timer);
    }
  }
}
