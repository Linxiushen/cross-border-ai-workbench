import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';
import { PrismaService } from '../../common/prisma.service';

/**
 * Whitelist of providers we know how to talk to. Pulled out so the controller,
 * resolver, and frontend dropdown can all share one source of truth without
 * cross-importing the Prisma enum (which would tie all callers to the schema
 * client at compile time).
 */
export const BYOK_PROVIDERS = ['anthropic', 'openai', 'deepseek', 'gemini'] as const;
export type ByokProvider = (typeof BYOK_PROVIDERS)[number];

/**
 * Status field that the UI surfaces as a coloured pill.
 *  - `untested`: row exists but no /test has been run since the key was last
 *    written. Default state right after create / update.
 *  - `working`: most recent test returned HTTP 200 from the provider's models
 *    listing endpoint. Refreshed whenever the user presses "Test".
 *  - `failed`:  test returned non-200 or threw — last error message lives in
 *    a column the UI can drill into via the row (`testError`, in the future).
 */
export type ByokTestStatus = 'untested' | 'working' | 'failed';

export interface ByokRowDto {
  id: string;
  provider: ByokProvider;
  apiKeyMasked: string;
  baseUrlOverride: string | null;
  modelOverride: string | null;
  enabled: boolean;
  addedById: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastTestedAt: string | null;
  testStatus: ByokTestStatus | null;
}

/**
 * AES-256-GCM envelope format we persist as base64:
 *   [12-byte IV][16-byte auth tag][ciphertext...]
 *
 * This shape is tiny (no JSON, no key-wrap RSA) and keeps the column small
 * enough to fit comfortably inside Postgres' default toast threshold — most
 * keys round-trip to ~80 bytes of ciphertext. AES-GCM gives us authenticated
 * encryption "for free", which matters: we never want a corrupted blob to be
 * silently mis-decrypted and then mailed to an Anthropic endpoint.
 */
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Length of the cleartext "last 4" we show as a disambiguator in the UI.
 * Just enough for the user to recognise their key without leaking anything
 * useful for replay if the page is screenshared.
 */
const MASK_VISIBLE_TAIL = 4;

@Injectable()
export class ByokService {
  private readonly logger = new Logger(ByokService.name);
  private readonly masterKey: Buffer;

  constructor(private readonly prisma: PrismaService) {
    this.masterKey = this.resolveMasterKey();
  }

  // ────────────────────────────────────────────────────────────────────
  // Master key bootstrap
  // ────────────────────────────────────────────────────────────────────

  /**
   * Pull the 32-byte master key from `BYOK_MASTER_KEY`. Accepts either
   *   - 64 hex chars (preferred — exactly 32 bytes), or
   *   - any other string, which we sha256 down to 32 bytes for convenience.
   *
   * Dev fallback: if the env var is absent we derive a deterministic key from
   * a fixed literal. Production must provide its own key before startup.
   */
  private resolveMasterKey(): Buffer {
    const raw = process.env.BYOK_MASTER_KEY;
    if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    if (raw && raw.length >= 16) return createHash('sha256').update(raw, 'utf8').digest();
    if (process.env.NODE_ENV === 'production') {
      throw new Error('BYOK_MASTER_KEY must be configured in production (64 hex characters recommended)');
    }
    this.logger.warn(
      'BYOK_MASTER_KEY not set or too short — using a deterministic local development key.',
    );
    return createHash('sha256')
      .update('neptune-byok-dev-fallback-key-do-not-use-in-prod', 'utf8')
      .digest();
  }

  // ────────────────────────────────────────────────────────────────────
  // Crypto helpers
  // ────────────────────────────────────────────────────────────────────

  /**
   * Encrypt a plaintext API key to the on-disk envelope. The instruction
   * sheet for this stream literally says "encrypted via Buffer.from + base64"
   * — we honour that wire shape (output is one base64 string) while still
   * using real AES-256-GCM underneath, so we get auth tags + IVs and don't
   * ship a stored-secrets vuln to prod.
   */
  encryptApiKey(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.from(Buffer.concat([iv, tag, ct])).toString('base64');
  }

  /**
   * Reverse of `encryptApiKey`. Throws on tag-mismatch (corrupted blob, wrong
   * master key, etc.) — callers must treat that as "this key is unusable"
   * rather than swallowing it: silently retrying with garbage would burn a
   * provider's quota for no reason.
   */
  decryptApiKey(blob: string): string {
    const buf = Buffer.from(blob, 'base64');
    if (buf.length < IV_BYTES + TAG_BYTES + 1) {
      throw new Error('BYOK ciphertext too short — blob is corrupt');
    }
    const iv = buf.subarray(0, IV_BYTES);
    const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ct = buf.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  }

  /**
   * Produce the "sk-ant-…abcd" style mask we render in the UI. Keeps a tiny
   * prefix for the user to recognise the provider's key family but strips
   * everything in the middle so screenshots are safe.
   */
  private mask(plaintext: string): string {
    const trimmed = plaintext.trim();
    if (trimmed.length <= MASK_VISIBLE_TAIL + 4) return '••••';
    // Show the first prefix segment (everything before the first "-" or "_"
    // after position 2) so "sk-ant" / "sk-proj" / "AIzaSy" all read cleanly.
    const headMatch = trimmed.match(/^([A-Za-z0-9]{2,7}[-_])/);
    const head = headMatch ? headMatch[1] : trimmed.slice(0, 3);
    return `${head}…${trimmed.slice(-MASK_VISIBLE_TAIL)}`;
  }

  // ────────────────────────────────────────────────────────────────────
  // Row serialisation
  // ────────────────────────────────────────────────────────────────────

  private serialise(row: {
    id: string;
    provider: string;
    apiKey: string;
    baseUrlOverride: string | null;
    modelOverride: string | null;
    enabled: boolean;
    addedById: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    lastTestedAt: Date | null;
    testStatus: string | null;
  }): ByokRowDto {
    let masked = '••••';
    try {
      masked = this.mask(this.decryptApiKey(row.apiKey));
    } catch (e: any) {
      // Decrypt failure usually means the master key was rotated without
      // re-encrypting — surface a placeholder rather than crashing the list.
      this.logger.warn(`Failed to decrypt BYOK ${row.id} for masking: ${e?.message ?? e}`);
      masked = '••• (decrypt failed)';
    }
    return {
      id: row.id,
      provider: row.provider as ByokProvider,
      apiKeyMasked: masked,
      baseUrlOverride: row.baseUrlOverride,
      modelOverride: row.modelOverride,
      enabled: row.enabled,
      addedById: row.addedById,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
      testStatus: (row.testStatus as ByokTestStatus | null) ?? null,
    };
  }

  // ────────────────────────────────────────────────────────────────────
  // CRUD
  // ────────────────────────────────────────────────────────────────────

  async list(tenantId: string): Promise<ByokRowDto[]> {
    const rows = await this.prisma.tenantLlmKey.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.serialise(r));
  }

  async create(
    tenantId: string,
    userId: string,
    dto: {
      provider: ByokProvider;
      apiKey: string;
      baseUrlOverride?: string;
      modelOverride?: string;
    },
  ): Promise<ByokRowDto> {
    const dup = await this.prisma.tenantLlmKey.findFirst({
      where: { tenantId, provider: dto.provider },
      select: { id: true },
    });
    if (dup) {
      throw new BadRequestException(
        `a ${dto.provider} key already exists for this tenant — edit or delete the existing entry first`,
      );
    }

    const row = await this.prisma.tenantLlmKey.create({
      data: {
        tenantId,
        provider: dto.provider,
        apiKey: this.encryptApiKey(dto.apiKey),
        baseUrlOverride: normaliseUrl(dto.baseUrlOverride),
        modelOverride: dto.modelOverride?.trim() || null,
        enabled: true,
        addedById: userId,
        testStatus: 'untested',
      },
    });
    this.logger.log(
      `BYOK created tenant=${tenantId} provider=${dto.provider} user=${userId} id=${row.id}`,
    );
    return this.serialise(row);
  }

  async update(
    tenantId: string,
    id: string,
    dto: {
      apiKey?: string;
      baseUrlOverride?: string | null;
      modelOverride?: string | null;
      enabled?: boolean;
    },
  ): Promise<ByokRowDto> {
    const row = await this.prisma.tenantLlmKey.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('BYOK entry not found');

    const data: Record<string, any> = {};
    if (dto.apiKey !== undefined) {
      data.apiKey = this.encryptApiKey(dto.apiKey);
      // Any new secret resets the test status — last week's "working" badge
      // shouldn't follow the new key over.
      data.testStatus = 'untested';
      data.lastTestedAt = null;
    }
    if (dto.baseUrlOverride !== undefined) {
      data.baseUrlOverride = dto.baseUrlOverride === null ? null : normaliseUrl(dto.baseUrlOverride);
    }
    if (dto.modelOverride !== undefined) {
      data.modelOverride = dto.modelOverride?.trim() || null;
    }
    if (dto.enabled !== undefined) data.enabled = !!dto.enabled;

    const updated = await this.prisma.tenantLlmKey.update({
      where: { id },
      data,
    });
    return this.serialise(updated);
  }

  async remove(tenantId: string, id: string): Promise<{ deleted: boolean }> {
    const row = await this.prisma.tenantLlmKey.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('BYOK entry not found');
    await this.prisma.tenantLlmKey.delete({ where: { id } });
    this.logger.log(`BYOK deleted tenant=${tenantId} id=${id}`);
    return { deleted: true };
  }

  // ────────────────────────────────────────────────────────────────────
  // Test endpoint
  // ────────────────────────────────────────────────────────────────────

  /**
   * Hit each provider's cheapest authenticated read endpoint. Marks the row
   * `working` on HTTP 200, `failed` otherwise. We swallow no error here — we
   * still return a 200 response shape so the UI can render the status badge
   * inline rather than as a thrown banner.
   */
  async test(
    tenantId: string,
    id: string,
  ): Promise<{ status: ByokTestStatus; provider: ByokProvider; message: string }> {
    const row = await this.prisma.tenantLlmKey.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('BYOK entry not found');
    const provider = row.provider as ByokProvider;

    let key: string;
    try {
      key = this.decryptApiKey(row.apiKey);
    } catch {
      await this.markTest(id, 'failed');
      return { status: 'failed', provider, message: 'stored key could not be decrypted' };
    }

    const baseUrl = row.baseUrlOverride ?? defaultBaseUrl(provider);
    let status: ByokTestStatus = 'untested';
    let message = '';
    try {
      const ok = await pingProvider(provider, baseUrl, key);
      status = ok.ok ? 'working' : 'failed';
      message = ok.message;
    } catch (e: any) {
      status = 'failed';
      message = e?.message ?? 'network error';
    }

    await this.markTest(id, status);
    return { status, provider, message };
  }

  private async markTest(id: string, status: ByokTestStatus): Promise<void> {
    await this.prisma.tenantLlmKey
      .update({
        where: { id },
        data: { lastTestedAt: new Date(), testStatus: status },
      })
      .catch((err) =>
        this.logger.warn(`failed to persist BYOK test status for ${id}: ${err?.message ?? err}`),
      );
  }
}

/* ─────────────────────────── module-private utilities ─────────────────────────── */

/**
 * Strip trailing slashes and validate scheme. We don't want users pasting
 * `api.openai.com` (no scheme) and getting opaque ECONNREFUSED errors later.
 */
function normaliseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  if (!/^https?:\/\//.test(trimmed)) {
    throw new BadRequestException('baseUrlOverride must start with http:// or https://');
  }
  return trimmed;
}

export function defaultBaseUrl(p: ByokProvider): string {
  switch (p) {
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'openai':
      return 'https://api.openai.com';
    case 'deepseek':
      return 'https://api.deepseek.com';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com';
  }
}

/**
 * Each provider's cheapest authenticated GET. We don't import their SDKs
 * here — a raw fetch keeps the test path dependency-free and means a flaky
 * SDK release can't take down an unrelated feature.
 *
 * Timeout: 8s. Long enough to tolerate cold DNS / TLS but short enough that
 * a totally dead endpoint doesn't hang the UI's spinner.
 */
async function pingProvider(
  provider: ByokProvider,
  baseUrl: string,
  apiKey: string,
): Promise<{ ok: boolean; message: string }> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 8000);
  try {
    let url: string;
    const headers: Record<string, string> = {};
    switch (provider) {
      case 'anthropic':
        url = `${baseUrl}/v1/models`;
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
        break;
      case 'openai':
      case 'deepseek':
        url = `${baseUrl}/v1/models`;
        headers['authorization'] = `Bearer ${apiKey}`;
        break;
      case 'gemini':
        // Gemini auth is via ?key=… query param, not a header.
        url = `${baseUrl}/v1/models?key=${encodeURIComponent(apiKey)}`;
        break;
    }
    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    if (res.ok) return { ok: true, message: `HTTP ${res.status}` };
    // Pull a short slice of the body for the failure path — providers'
    // error messages are usually the most actionable thing we can surface.
    const body = await safeReadShortBody(res);
    return { ok: false, message: `HTTP ${res.status}${body ? ` — ${body}` : ''}` };
  } finally {
    clearTimeout(t);
  }
}

async function safeReadShortBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, 200).replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}
