import { describe, expect, it, vi } from 'vitest';
import { SsoService } from './sso.service';

const input = { tenantId: 'caller', type: 'oidc' as const, emailDomain: 'company.example', issuer: 'https://login.example', clientId: 'client', clientSecret: 'private-client-secret' };
function setup() {
  const prisma = {
    membership: { findUnique: vi.fn().mockResolvedValue({ role: 'owner' }) },
    idpConfig: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({ ...input, id: 'idp' }), findMany: vi.fn().mockResolvedValue([{ ...input, id: 'idp' }]) },
  };
  const request = vi.fn();
  return { prisma, request, service: new SsoService(prisma as any, {} as any, { request } as any) };
}

describe('SSO tenant ownership and secret boundaries', () => {
  it('requires tenant manager membership before any identity provider mutation', async () => {
    const { prisma, service } = setup(); prisma.membership.findUnique.mockResolvedValue({ role: 'member' });
    await expect(service.upsertIdp(input, 'member')).rejects.toMatchObject({ status: 403 });
    expect(prisma.idpConfig.upsert).not.toHaveBeenCalled();
  });

  it('does not allow one tenant to overwrite a domain owned by another', async () => {
    const { prisma, service } = setup(); prisma.idpConfig.findUnique.mockResolvedValue({ tenantId: 'victim' });
    await expect(service.upsertIdp(input, 'owner')).rejects.toMatchObject({ status: 400 });
    expect(prisma.idpConfig.upsert).not.toHaveBeenCalled();
  });

  it('fences the actual upsert by tenant and does not return the saved client secret', async () => {
    const { prisma, service } = setup();
    const saved = await service.upsertIdp(input, 'owner');
    expect(prisma.idpConfig.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { emailDomain: 'company.example', tenantId: 'caller' } }));
    expect(saved.hasClientSecret).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('private-client-secret');
    expect(saved).not.toHaveProperty('clientSecret');
  });

  it('redacts all identity provider listing responses', async () => {
    const { service } = setup();
    const rows = await service.listIdps('caller');
    expect(rows[0].hasClientSecret).toBe(true);
    expect(rows[0]).not.toHaveProperty('clientSecret');
  });

  it('rejects a literal private issuer before persisting configuration', async () => {
    const { prisma, service } = setup();
    await expect(service.upsertIdp({ ...input, issuer: 'http://127.0.0.1/private' }, 'owner')).rejects.toMatchObject({ status: 400 });
    expect(prisma.idpConfig.upsert).not.toHaveBeenCalled();
  });

  it('applies public DNS pinning and bounded reads to provider-returned endpoints', async () => {
    const { service, request } = setup(); request.mockResolvedValue(new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }));
    const response = await (service as any).oidcFetch('https://login.example/token', { method: 'POST', body: new URLSearchParams({ code: 'test-code' }), headers: new Headers({ 'content-type': 'application/x-www-form-urlencoded' }) });
    expect(await response.json()).toEqual({ ok: true });
    expect(request).toHaveBeenCalledWith('https://login.example/token', expect.objectContaining({ publicOnly: true, redirect: 'manual', maxResponseBytes: 1024 * 1024, body: 'code=test-code', timeoutMs: 15_000 }));
  });
});
