import { describe, it, expect, vi } from 'vitest';
import { ToolCatalogController } from './tool-catalog.controller';
import { ToolCatalogService } from './tool-catalog.service';

/**
 * Pure-unit smoke for ToolCatalogController.
 *
 * Contract under test:
 *   GET  /v1/tools/catalog        -> list(query)         (JwtAuthGuard)
 *   GET  /v1/tools/catalog/:name  -> get(name)           (JwtAuthGuard)
 *   POST /v1/tools/invoke         -> invoke(user, dto)   (JwtAuthGuard + AdminGuard)
 *
 * Tenant isolation:
 *   - list / get are catalog-wide (registry is global), no tenant query injection.
 *   - invoke MUST take tenantId + userId from CurrentUser, never from body.
 *
 * No env vars, no real Prisma, no live LLM.
 */

function makeUser(tenantId = 'tenant-CTL', userId = 'user-1') {
  return { tenantId, userId, email: 'u@neptune.local' };
}

function makeCtl(stubs: Partial<ToolCatalogService> = {}) {
  const svc = {
    list: vi.fn().mockReturnValue({ items: [], total: 0, page: 1, pageSize: 24, categories: [] }),
    get: vi.fn(),
    invoke: vi.fn().mockResolvedValue({ tool: 'noop', durationMs: 0, result: { content: [] } }),
    ...stubs,
  } as unknown as ToolCatalogService;
  return { ctl: new ToolCatalogController(svc), svc: svc as any };
}

describe('ToolCatalogController — list', () => {
  it('forwards the query DTO straight to the service', () => {
    const { ctl, svc } = makeCtl({
      list: vi.fn().mockReturnValue({
        items: [{ name: 'image_generation' }],
        total: 1,
        page: 1,
        pageSize: 24,
        categories: [{ key: 'image', count: 1 }],
      }) as any,
    });
    const r = ctl.list({ page: 1, pageSize: 24, q: 'image' });
    expect(svc.list).toHaveBeenCalledWith({ page: 1, pageSize: 24, q: 'image' });
    expect(r.items[0].name).toBe('image_generation');
    expect(r.categories[0].key).toBe('image');
  });

  it('returns whatever shape the service yields (no controller-side reshaping)', () => {
    const fake = { items: [], total: 0, page: 5, pageSize: 10, categories: [] };
    const { ctl } = makeCtl({ list: vi.fn().mockReturnValue(fake) as any });
    expect(ctl.list({ page: 5, pageSize: 10 })).toBe(fake);
  });
});

describe('ToolCatalogController — get(:name)', () => {
  it('routes :name straight to service.get(name)', () => {
    const entry = { name: 'keyword_intel.reverse_asin', description: 'x', inputSchema: {} };
    const { ctl, svc } = makeCtl({ get: vi.fn().mockReturnValue(entry) as any });
    expect(ctl.get('keyword_intel.reverse_asin')).toBe(entry);
    expect(svc.get).toHaveBeenCalledWith('keyword_intel.reverse_asin');
  });

  it('propagates NotFoundException from service', () => {
    const err = new Error('tool not found: nope');
    const { ctl } = makeCtl({ get: vi.fn().mockImplementation(() => { throw err; }) as any });
    expect(() => ctl.get('nope')).toThrow('tool not found');
  });
});

describe('ToolCatalogController — invoke', () => {
  it('passes tenantId + userId from CurrentUser, body controls only name + input', async () => {
    const invoke = vi.fn().mockResolvedValue({ tool: 'image_generation', durationMs: 12, result: { content: [] } });
    const { ctl, svc } = makeCtl({ invoke: invoke as any });

    const user = makeUser('tenant-A', 'user-7');
    await ctl.invoke(user as any, {
      name: 'image_generation',
      input: { prompt: 'hi' },
    });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(svc.invoke).toHaveBeenCalledWith('image_generation', { prompt: 'hi' }, 'tenant-A', 'user-7');
  });

  it('defaults input to {} when caller omits it', async () => {
    const invoke = vi.fn().mockResolvedValue({ tool: 'noop', durationMs: 0, result: { content: [] } });
    const { ctl, svc } = makeCtl({ invoke: invoke as any });
    await ctl.invoke(makeUser('t1') as any, { name: 'noop' } as any);
    expect(svc.invoke).toHaveBeenCalledWith('noop', {}, 't1', 'user-1');
  });

  it('NEVER trusts a tenantId smuggled in body.input — service receives caller tenant only', async () => {
    const invoke = vi.fn().mockResolvedValue({ tool: 'http_request', durationMs: 1, result: { content: [] } });
    const { ctl, svc } = makeCtl({ invoke: invoke as any });

    // Attacker: caller is tenant-A but body claims tenantId=tenant-B
    await ctl.invoke(makeUser('tenant-A') as any, {
      name: 'http_request',
      input: { tenantId: 'tenant-B', url: 'http://example.com' },
    });

    const [, , passedTenant] = svc.invoke.mock.calls[0];
    expect(passedTenant).toBe('tenant-A');
    // The body's input.tenantId is forwarded as input data (worker decides whether to honor it),
    // but the CONTROLLER's tenant argument is the auth-derived one — that's the only one
    // downstream tools should trust.
  });
});

describe('ToolCatalogController — tenant isolation across calls', () => {
  it('two callers from different tenants get independent invoke() args', async () => {
    const invoke = vi.fn().mockResolvedValue({ tool: 'noop', durationMs: 0, result: { content: [] } });
    const { ctl, svc } = makeCtl({ invoke: invoke as any });

    await ctl.invoke(makeUser('tenant-A', 'uA') as any, { name: 'noop', input: {} });
    await ctl.invoke(makeUser('tenant-B', 'uB') as any, { name: 'noop', input: {} });

    expect(svc.invoke.mock.calls[0]).toEqual(['noop', {}, 'tenant-A', 'uA']);
    expect(svc.invoke.mock.calls[1]).toEqual(['noop', {}, 'tenant-B', 'uB']);
  });
});
