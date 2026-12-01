import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('persistent authenticated secret encryption', () => {
  it('uses a new nonce per envelope and authenticates tampering', async () => {
    vi.stubEnv('SSH_MASTER_KEY', 'a'.repeat(64)); vi.stubEnv('NODE_ENV', 'production'); vi.resetModules();
    const { sealSecret, openSecret } = await import('./secret-box');
    const plaintext = 'fixture only · 中文';
    const first = sealSecret(plaintext); const second = sealSecret(plaintext);
    expect(first).not.toBe(second); expect(first).not.toContain(plaintext);
    expect(openSecret(first)).toBe(plaintext);
    const altered = Buffer.from(first, 'base64'); altered[altered.length - 1] ^= 1;
    expect(() => openSecret(altered.toString('base64'))).toThrow();
  });

  it('fails closed in production without a persistent secret key', async () => {
    vi.stubEnv('SSH_MASTER_KEY', ''); vi.stubEnv('BYOK_MASTER_KEY', ''); vi.stubEnv('NODE_ENV', 'production'); vi.resetModules();
    const { sealSecret, openSecret } = await import('./secret-box');
    expect(() => sealSecret('fixture')).toThrow('must be configured');
    expect(() => openSecret(Buffer.alloc(32).toString('base64'))).toThrow('must be configured');
  });

  it('keeps existing development envelopes compatible without changing key precedence', async () => {
    vi.stubEnv('SSH_MASTER_KEY', ''); vi.stubEnv('BYOK_MASTER_KEY', ''); vi.stubEnv('NODE_ENV', 'development'); vi.resetModules();
    const { sealSecret, openSecret } = await import('./secret-box');
    const envelope = sealSecret('development fixture');
    vi.resetModules();
    expect((await import('./secret-box')).openSecret(envelope)).toBe('development fixture');
  });
});
