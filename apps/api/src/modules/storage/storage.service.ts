import { Injectable, Logger } from '@nestjs/common';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { readResponseBytes, requestPublicHttp } from '../../common/public-http';

const UPLOAD_URL_TTL = 900;
const PUBLIC_URL_TTL = 60 * 60 * 24 * 7;

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly s3: S3Client;
  readonly bucket: string;
  readonly publicEndpoint: string;

  constructor(private readonly http: GatewayHttpService) {
    this.bucket = process.env.S3_BUCKET || 'linkfox-assets';
    this.publicEndpoint = process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || 'http://localhost:9000';
    this.s3 = new S3Client({
      region: process.env.S3_REGION || 'us-east-1',
      endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY || 'linkfox',
        secretAccessKey: process.env.S3_SECRET_KEY || 'linkfox_dev_pwd',
      },
    });
  }

  async createUploadUrl(opts: {
    key: string;
    mimeType: string;
    contentLength?: number;
  }): Promise<{ uploadUrl: string; publicUrl: string; expiresIn: number }> {
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: opts.key,
      ContentType: opts.mimeType,
      ContentLength: opts.contentLength,
    });
    const uploadUrl = await getSignedUrl(this.s3, cmd, {
      expiresIn: UPLOAD_URL_TTL,
      signableHeaders: new Set(['content-type', ...(opts.contentLength === undefined ? [] : ['content-length'])]),
    });
    return {
      uploadUrl,
      publicUrl: this.publicUrlFor(opts.key),
      expiresIn: UPLOAD_URL_TTL,
    };
  }

  async createReadUrl(key: string): Promise<string> {
    const cmd = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    return getSignedUrl(this.s3, cmd, { expiresIn: PUBLIC_URL_TTL });
  }

  /** Read a trusted bucket key through the SDK, never through a user URL. */
  async readObject(key: string, opts: { maxBytes: number; signal: AbortSignal }): Promise<{ body: Buffer; contentType?: string }> {
    if (!key || !Number.isSafeInteger(opts.maxBytes) || opts.maxBytes < 1 || opts.maxBytes > 128 * 1024 * 1024) throw new Error('Invalid object read');
    opts.signal.throwIfAborted();
    const result = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: opts.signal });
    if (!result.Body) throw new Error('Object body is missing');
    const headers = new Headers();
    if (result.ContentLength !== undefined) headers.set('content-length', String(result.ContentLength));
    const response = new Response(result.Body.transformToWebStream() as ReadableStream, { headers });
    const body = await readResponseBytes(response, opts.maxBytes, opts.signal);
    opts.signal.throwIfAborted();
    return { body, contentType: result.ContentType };
  }

  async headObject(key: string): Promise<{ size: number; contentType?: string } | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: r.ContentLength ?? 0, contentType: r.ContentType };
    } catch {
      return null;
    }
  }

  /** Unlike optional object lookup, readiness must propagate access/network errors. */
  async checkBucket(signal: AbortSignal): Promise<void> {
    await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }), { abortSignal: signal });
  }

  publicUrlFor(key: string): string {
    return `${this.publicEndpoint}/${this.bucket}/${key}`;
  }

  buildKey(tenantId: string, kind: 'upload' | 'generated', filename: string): string {
    const yyyymm = new Date().toISOString().slice(0, 7);
    const safe = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const rand = Math.random().toString(36).slice(2, 10);
    return `${kind}/${tenantId}/${yyyymm}/${rand}_${safe}`;
  }

  /**
   * 服务端直接上传字节(给 worker 镜像 kie/外部 CDN 结果到我们自己的 bucket 用)。
   * 返回最终的 public URL 与 s3 URI。
   */
  async putObject(opts: {
    key: string;
    body: Buffer | Uint8Array;
    contentType: string;
    cacheControl?: string;
    signal?: AbortSignal;
  }): Promise<{ publicUrl: string; s3Uri: string; size: number }> {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: opts.key,
      Body: opts.body,
      ContentType: opts.contentType,
      CacheControl: opts.cacheControl ?? 'public, max-age=31536000, immutable',
    }), { abortSignal: opts.signal });
    return {
      publicUrl: this.publicUrlFor(opts.key),
      s3Uri: `s3://${this.bucket}/${opts.key}`,
      size: opts.body.byteLength,
    };
  }

  /**
   * 从一个外部 URL 抓字节并上传到我们自己的 bucket。kie.ai 那种"24h 后过期"的临时
   * CDN URL 必须先 mirror 否则用户的 Asset 会一夜之间变 404。
   *
   * 失败抛错(由调用方决定要不要回退到原始 URL)。
   */
  async mirrorFromUrl(opts: {
    sourceUrl: string;
    key: string;
    /** mime 若未给,会从响应 Content-Type 推断;再不行用 application/octet-stream */
    mimeType?: string;
    /** 单文件大小上限(字节),默认 100 MB */
    maxBytes?: number;
    /** 单次抓取超时(毫秒),默认 30 s */
    timeoutMs?: number;
  }): Promise<{ publicUrl: string; s3Uri: string; mimeType: string; size: number }> {
    const maxBytes = opts.maxBytes ?? 100 * 1024 * 1024;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 128 * 1024 * 1024) throw new Error('Invalid media size limit');
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new Error('Invalid media timeout');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('Media mirror timed out')), timeoutMs);
    try {
      const res = await requestPublicHttp(this.http, opts.sourceUrl, {
        signal: ctrl.signal, timeoutMs, maxResponseBytes: maxBytes, maxRedirects: 3,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Media source returned HTTP ${res.status}`);
      }
      const buf = await readResponseBytes(res, maxBytes, ctrl.signal);
      const mimeType =
        opts.mimeType ||
        res.headers.get('content-type')?.split(';')[0].trim() ||
        'application/octet-stream';
      ctrl.signal.throwIfAborted();
      const put = await this.putObject({ key: opts.key, body: buf, contentType: mimeType, signal: ctrl.signal });
      ctrl.signal.throwIfAborted();
      return { ...put, mimeType };
    } finally {
      clearTimeout(timer);
    }
  }
}
