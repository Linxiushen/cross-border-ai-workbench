import { afterEach, describe, expect, it, vi } from 'vitest';
import { ByokService } from './byok.service';
import type { PrismaService } from '../../common/prisma.service';

describe('ByokService master key', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses a missing master key in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BYOK_MASTER_KEY', '');

    expect(() => new ByokService({} as PrismaService)).toThrow(/BYOK_MASTER_KEY must be configured/);
  });

  it('uses the configured key to encrypt and decrypt', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BYOK_MASTER_KEY', 'a'.repeat(64));

    const service = new ByokService({} as PrismaService);
    const encrypted = service.encryptApiKey('example-provider-key');
    expect(encrypted).not.toContain('example-provider-key');
    expect(service.decryptApiKey(encrypted)).toBe('example-provider-key');
  });
});
