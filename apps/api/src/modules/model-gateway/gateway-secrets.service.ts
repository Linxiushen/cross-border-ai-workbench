import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** Secrets never cross the API boundary; the random nonce also prevents equality leaks. */
@Injectable()
export class GatewaySecretsService {
  private key(): Buffer {
    const raw = process.env.MODEL_GATEWAY_MASTER_KEY || process.env.BYOK_MASTER_KEY;
    if (raw && /^[a-f\d]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    if (raw && raw.length >= 16) return createHash('sha256').update(raw).digest();
    throw new ServiceUnavailableException('Configure MODEL_GATEWAY_MASTER_KEY or BYOK_MASTER_KEY (at least 16 characters) before saving model credentials');
  }

  encrypt(secret: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), nonce);
    const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
  }

  decrypt(encrypted: string): string {
    const value = Buffer.from(encrypted, 'base64');
    if (value.length < 29) throw new ServiceUnavailableException('Stored gateway credential is invalid; replace it in connection settings');
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key(), value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      throw new ServiceUnavailableException('Stored gateway credential could not be decrypted; check the master key or replace the credential');
    }
  }
}
