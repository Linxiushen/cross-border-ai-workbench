import { Injectable, Logger } from '@nestjs/common';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const UPLOAD_URL_TTL = 900;
const PUBLIC_URL_TTL = 60 * 60 * 24 * 7;

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly s3: S3Client;
  readonly bucket: string;
  readonly publicEndpoint: string;

  constructor() {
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
    maxSizeBytes?: number;
  }): Promise<{ uploadUrl: string; publicUrl: string; expiresIn: number }> {
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: opts.key,
      ContentType: opts.mimeType,
    });
    const uploadUrl = await getSignedUrl(this.s3, cmd, { expiresIn: UPLOAD_URL_TTL });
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

  async headObject(key: string): Promise<{ size: number; contentType?: string } | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: r.ContentLength ?? 0, contentType: r.ContentType };
    } catch {
      return null;
    }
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
  }): Promise<{ publicUrl: string; s3Uri: string; size: number }> {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: opts.key,
      Body: opts.body,
      ContentType: opts.contentType,
      CacheControl: opts.cacheControl ?? 'public, max-age=31536000, immutable',
    }));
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
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(opts.sourceUrl, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`fetch ${opts.sourceUrl} → HTTP ${res.status}`);
      const cl = res.headers.get('content-length');
      if (cl && parseInt(cl, 10) > maxBytes) {
        throw new Error(`source too large: ${cl} > ${maxBytes}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw new Error(`source too large after download: ${buf.byteLength} > ${maxBytes}`);
      }
      const mimeType =
        opts.mimeType ||
        res.headers.get('content-type')?.split(';')[0].trim() ||
        'application/octet-stream';
      const put = await this.putObject({ key: opts.key, body: buf, contentType: mimeType });
      return { ...put, mimeType };
    } finally {
      clearTimeout(timer);
    }
  }
}
