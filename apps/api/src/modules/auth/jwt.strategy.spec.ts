import { describe, expect, it, vi } from 'vitest';

vi.mock('../../common/env', () => ({ env: () => ({ JWT_SECRET: 'unit-test-signing-secret-at-least-sixteen-chars' }) }));

import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy access token boundary', () => {
  const strategy = new JwtStrategy();
  const claims = { sub: 'qa-user', tenant_id: 'qa-tenant', email: 'qa@example.test' };

  it('accepts existing access tokens without a type claim', async () => {
    await expect(strategy.validate(claims)).resolves.toEqual({ userId: 'qa-user', tenantId: 'qa-tenant', email: 'qa@example.test' });
  });

  it('accepts an explicitly typed access token', async () => {
    await expect(strategy.validate({ ...claims, type: 'access' })).resolves.toHaveProperty('userId', 'qa-user');
  });

  it.each([
    ['refresh token', { ...claims, type: 'refresh' }],
    ['other token purpose', { ...claims, type: 'reset_password' }],
    ['missing user', { tenant_id: claims.tenant_id, email: claims.email }],
    ['missing tenant', { sub: claims.sub, email: claims.email }],
    ['missing email', { sub: claims.sub, tenant_id: claims.tenant_id }],
    ['empty identity', { ...claims, sub: '  ' }],
    ['non-string tenant', { ...claims, tenant_id: 123 }],
    ['empty payload', null],
  ])('rejects %s at the API authentication boundary', async (_name, payload) => {
    await expect(strategy.validate(payload)).rejects.toMatchObject({ status: 401 });
  });
});
