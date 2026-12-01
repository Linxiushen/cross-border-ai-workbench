import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiaodaBridgeService } from './miaoda-bridge.service';

describe('published Miaoda HTTP bridge', () => {
  beforeEach(() => {
    vi.stubEnv('MIAODA_APP_ENDPOINT', 'https://app.example/openapi/workstation');
    vi.stubEnv('MIAODA_APP_API_KEY', 'secret');
    vi.stubEnv('MIAODA_ALLOWED_TENANT_ID', 'tenant');
    vi.stubEnv('MIAODA_ALLOWED_USER_ID', 'user');
  });
  afterEach(() => vi.unstubAllEnvs());
  const fixture = () => {
    const prisma = { workstationTask: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, workstationArtifact: { create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'artifact', ...data })) }, $transaction: vi.fn() };
    prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
    const projects = { assertTaskAccess: vi.fn().mockResolvedValue({ id: 'task', version: 1, status: 'ready', title: 'Report', goal: 'verified data', plan: 'approved plan', project: { name: 'Product', facts: 'ceramic' } }) };
    const http = { validateUrl: vi.fn((url) => new URL(url)), request: vi.fn(async (_url, init) => { const body = JSON.parse(init.body); return new Response(JSON.stringify({ schemaVersion: 1, requestId: body.requestId, ok: true, result: { summary: 'actual response' } }), { headers: { 'content-type': 'application/json' } }); }) };
    return { prisma, projects, http, service: new MiaodaBridgeService(prisma as any, http as any, projects as any) };
  };

  it('does not expose configured keys/endpoints or allow another owner to use deployment credentials', async () => {
    const f = fixture();
    expect(f.service.status('other', 'user')).toMatchObject({ configured: false, available: false });
    expect(JSON.stringify(f.service.status('tenant', 'user'))).not.toContain('secret');
    await expect(f.service.run('other', 'user', 'task', 1)).rejects.toThrow('尚未');
    expect(f.http.request).not.toHaveBeenCalled();
  });

  it('uses owner checks, CAS before remote call, and persists review-only JSON with provenance', async () => {
    const f = fixture();
    const artifact = await f.service.run('tenant', 'user', 'task', 1);
    expect(f.projects.assertTaskAccess).toHaveBeenCalledWith('tenant', 'user', 'task');
    expect(f.prisma.workstationTask.updateMany.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant', userId: 'user', version: 1, status: 'ready' });
    expect(f.prisma.workstationTask.updateMany.mock.calls[1][0].data.status).toBe('review');
    expect(artifact).toMatchObject({ kind: 'json', sourceType: 'miaoda', content: { engine: 'miaoda-http-bridge', result: { summary: 'actual response' } } });
    expect(JSON.parse(f.http.request.mock.calls[0][1].body)).not.toHaveProperty('tenantId');
  });

  it('rejects stale or concurrently claimed task before external submission', async () => {
    const f = fixture();
    await expect(f.service.run('tenant', 'user', 'task', 9)).rejects.toThrow('刷新');
    f.prisma.workstationTask.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(f.service.run('tenant', 'user', 'task', 1)).rejects.toThrow('执行');
    expect(f.http.request).not.toHaveBeenCalled();
  });

  it('never retries remote timeouts and does not manufacture an artifact', async () => {
    const f = fixture();
    f.http.request.mockRejectedValueOnce(new Error('timeout'));
    await expect(f.service.run('tenant', 'user', 'task', 1)).rejects.toThrow('不会自动重试');
    expect(f.http.request).toHaveBeenCalledTimes(1);
    expect(f.prisma.workstationArtifact.create).not.toHaveBeenCalled();
    expect(f.prisma.workstationTask.updateMany.mock.calls[1][0].data).toMatchObject({ status: 'failed', runToken: null });
  });

  it('requires correlated success envelope before storing any result', async () => {
    const f = fixture();
    f.http.request.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, result: 'uncorrelated' }), { headers: { 'content-type': 'application/json' } }));
    await expect(f.service.run('tenant', 'user', 'task', 1)).rejects.toThrow('桥接协议');
    expect(f.prisma.workstationArtifact.create).not.toHaveBeenCalled();
  });
});
