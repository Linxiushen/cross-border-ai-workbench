import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * SecretBox —— AES-256-GCM 信封加密(与 BYOK 同口径)，用于在 DB 里存 SSH 口令/私钥。
 * 密钥来源：SSH_MASTER_KEY → BYOK_MASTER_KEY → 派生 dev fallback(并应在生产设置真钥)。
 * 信封格式：base64(iv[12] | tag[16] | ciphertext)。
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;

let cachedKey: Buffer | null = null;

function masterKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.SSH_MASTER_KEY || process.env.BYOK_MASTER_KEY;
  if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) cachedKey = Buffer.from(raw, 'hex');
  else if (raw && raw.length >= 16) cachedKey = createHash('sha256').update(raw, 'utf8').digest();
  else {
    if (process.env.NODE_ENV === 'production') throw new Error('SSH_MASTER_KEY or BYOK_MASTER_KEY must be configured for production secrets');
    cachedKey = createHash('sha256').update('neptune-ssh-dev-fallback-key-do-not-use-in-prod', 'utf8').digest();
  }
  return cachedKey;
}

export function sealSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString('base64');
}

export function openSecret(blob: string): string {
  const buf = Buffer.from(blob, 'base64');
  if (buf.length < IV_BYTES + TAG_BYTES + 1) throw new Error('SSH secret ciphertext 损坏');
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ct = buf.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', masterKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
