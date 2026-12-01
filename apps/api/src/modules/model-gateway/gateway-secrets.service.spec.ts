import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewaySecretsService } from './gateway-secrets.service';

describe('gateway credential encryption', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('encrypts with fresh nonces and authenticates stored ciphertext', () => {
    vi.stubEnv('MODEL_GATEWAY_MASTER_KEY', 'a'.repeat(64));
    const service = new GatewaySecretsService();
    const first = service.encrypt('test-credential');
    expect(first).not.toContain('test-credential');
    expect(service.encrypt('test-credential')).not.toBe(first);
    expect(service.decrypt(first)).toBe('test-credential');
    const corrupted = Buffer.from(first, 'base64');
    corrupted[corrupted.length - 1] ^= 1;
    expect(() => service.decrypt(corrupted.toString('base64'))).toThrow(/could not be decrypted/);
  });
  it.each(['production', 'development', 'test'])('refuses to persist credentials without a master key in %s', (environment) => {
    vi.stubEnv('NODE_ENV', environment);
    vi.stubEnv('MODEL_GATEWAY_MASTER_KEY', '');
    vi.stubEnv('BYOK_MASTER_KEY', '');
    expect(() => new GatewaySecretsService().encrypt('test-credential')).toThrow(/MASTER_KEY/);
  });
});
