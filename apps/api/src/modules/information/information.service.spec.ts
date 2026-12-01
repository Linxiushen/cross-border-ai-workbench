import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InformationService } from './information.service';

const tenant = 'tenant-a'; const manager = 'owner-a';
const entry = { id: 'entry-a', title: 'Model release', summary: 'Useful update', url: 'https://news.example.com/release', publishedAt: '2026-11-11T00:00:00Z' };
const fetched = () => ({ url: 'https://news.example.com/feed', title: 'News', entries: [{ ...entry, title: 'New cached title' }], etag: '"new"', lastModified: 'Wed, 11 Nov 2026 00:00:00 GMT' });

function source(overrides: Record<string, any> = {}): any {
  return { id: 'source-a', tenantId: tenant, createdBy: manager, name: 'News source', url: 'https://news.example.com/feed', kind: 'feed', enabled: true, inOpening: true,
    snapshot: [entry], feedTitle: 'Cached feed', etag: '"old"', lastModified: null, lastFetchedAt: new Date(Date.now() - 60_000), nextRefreshAt: new Date(Date.now() - 1_000), lastError: null,
    configVersion: 1, refreshToken: null, refreshLeaseUntil: null, createdAt: new Date('2026-11-01T00:00:00Z'), updatedAt: new Date(), ...overrides };
}

function matches(row: Record<string, any>, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return condition.some((candidate: any) => matches(row, candidate));
    if (condition instanceof Date) return row[key] instanceof Date && row[key].getTime() === condition.getTime();
    if (condition && typeof condition === 'object' && 'lte' in condition) return row[key] !== null && row[key] <= condition.lte;
    return row[key] === condition;
  });
}

function harness(initial = [source()]) {
  const rows = new Map(initial.map(row => [row.id, structuredClone(row)]));
  const roles = new Map([[`${tenant}:${manager}`, 'owner'], [`${tenant}:member`, 'member'], ['tenant-b:admin-b', 'admin']]);
  const prisma: any = {
    membership: { findUnique: vi.fn(async ({ where }: any) => { const role = roles.get(`${where.tenantId_userId.tenantId}:${where.tenantId_userId.userId}`); return role ? { role } : null; }) },
    $queryRaw: vi.fn(async () => [{ id: tenant }]),
    infoSource: {
      findFirst: vi.fn(async ({ where }: any) => structuredClone([...rows.values()].find(row => matches(row, where)) ?? null)),
      findMany: vi.fn(async ({ where, take }: any) => [...rows.values()].filter(row => matches(row, where)).slice(0, take).map(row => structuredClone(row))),
      count: vi.fn(async ({ where }: any) => [...rows.values()].filter(row => matches(row, where)).length),
      create: vi.fn(async ({ data }: any) => {
        if ([...rows.values()].some(row => row.tenantId === data.tenantId && row.url === data.url)) throw Object.assign(new Error('duplicate'), { code: 'P2002' });
        const row = source({ id: `created-${rows.size}`, ...data }); rows.set(row.id, structuredClone(row)); return row;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of rows.values()) {
          if (!matches(row, where)) continue;
          for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === 'object' && 'increment' in value ? row[key] + (value as any).increment : structuredClone(value);
          count++;
        }
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }: any) => { let count = 0; for (const row of rows.values()) if (matches(row, where)) { rows.delete(row.id); count++; } return { count }; }),
    },
  };
  prisma.$transaction = vi.fn(async (action: any) => action(prisma));
  const fetcher = { fetch: vi.fn(async () => fetched()) };
  const http = { validateUrl: vi.fn() };
  return { service: new InformationService(prisma, fetcher as any, http as any), prisma, fetcher, http, rows, roles };
}

describe('information subscriptions, tenancy and cache state', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  it('lists only tenant-owned sources and excludes internal leases, validators and author identity', async () => {
    h.rows.set('source-b', source({ id: 'source-b', tenantId: 'tenant-b', name: 'Foreign private source' }));
    const result = await h.service.list(tenant, 'member');
    expect(result.canManage).toBe(false);
    expect(result.sources).toHaveLength(1);
    expect(h.prisma.infoSource.findMany.mock.calls[0][0].where).toEqual({ tenantId: tenant });
    expect(result.sources[0]).not.toHaveProperty('refreshToken');
    expect(result.sources[0]).not.toHaveProperty('etag');
    expect(result.sources[0]).not.toHaveProperty('createdBy');
    expect(JSON.stringify(result)).not.toContain('Foreign private source');
  });

  it.each(['preview', 'create', 'update', 'remove', 'refresh'])('requires an owner/admin before %s can fetch or mutate anything', async action => {
    const operations: Record<string, () => Promise<unknown>> = {
      preview: () => h.service.preview(tenant, 'member', { url: 'https://news.example.com/feed', kind: 'feed' }),
      create: () => h.service.create(tenant, 'member', { url: 'https://news.example.com/feed', kind: 'feed' }),
      update: () => h.service.update(tenant, 'member', 'source-a', { enabled: false }),
      remove: () => h.service.remove(tenant, 'member', 'source-a'),
      refresh: () => h.service.refresh(tenant, 'member', 'source-a'),
    };
    await expect(operations[action]()).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.fetcher.fetch).not.toHaveBeenCalled(); expect(h.prisma.infoSource.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.infoSource.create).not.toHaveBeenCalled(); expect(h.prisma.infoSource.deleteMany).not.toHaveBeenCalled();
  });

  it('does not reveal or refresh another tenant source even to this tenant owner', async () => {
    h.rows.set('foreign', source({ id: 'foreign', tenantId: 'tenant-b' }));
    await expect(h.service.refresh(tenant, manager, 'foreign')).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.update(tenant, manager, 'foreign', { name: 'hijacked' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.remove(tenant, manager, 'foreign')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.rows.get('foreign')?.name).toBe('News source');
    expect(h.fetcher.fetch).not.toHaveBeenCalled();
  });

  it('validates media/link cards without fetching remote HTML or executing a player', async () => {
    const preview = await h.service.preview(tenant, manager, { url: 'https://media.example.com/demo.mp4', kind: 'video' });
    expect(preview.entries[0]).toMatchObject({ mediaUrl: 'https://media.example.com/demo.mp4', mediaKind: 'video' });
    expect(h.http.validateUrl).toHaveBeenCalledWith('https://media.example.com/demo.mp4', true);
    expect(h.fetcher.fetch).not.toHaveBeenCalled();
    await expect(h.service.preview(tenant, manager, { url: 'https://news.example.com/feed?token=secret', kind: 'link' })).rejects.toThrow(/凭据/);
  });

  it('does not leak upstream exception details simply because they contain Chinese words', async () => {
    h.fetcher.fetch.mockRejectedValueOnce(new Error('来源 API secret-provider-password and access token'));
    const pending = h.service.preview(tenant, manager, { url: 'https://news.example.com/feed', kind: 'feed' });
    await expect(pending).rejects.toBeInstanceOf(BadRequestException);
    await expect(pending).rejects.not.toThrow(/secret-provider-password/);
    h.fetcher.fetch.mockRejectedValueOnce(new BadGatewayException('来源暂不可用（HTTP 429）'));
    await expect(h.service.preview(tenant, manager, { url: 'https://news.example.com/feed', kind: 'feed' })).rejects.toThrow('来源暂不可用（HTTP 429）');
  });

  it('creates a source behind a tenant row lock and only counts this tenant toward its limit', async () => {
    h = harness(Array.from({ length: 12 }, (_, index) => source({ id: `existing-${index}`, url: `https://news.example.com/${index}` })));
    await expect(h.service.create(tenant, manager, { url: 'https://media.example.com/new', kind: 'link' })).rejects.toThrow(/12/);
    expect(h.prisma.$queryRaw).toHaveBeenCalled();
    expect(h.prisma.infoSource.create).not.toHaveBeenCalled();
    const result = await h.service.create('tenant-b', 'admin-b', { url: 'https://media.example.com/new', kind: 'link', name: 'My source' });
    expect(result.name).toBe('My source');
    expect(h.prisma.infoSource.count.mock.calls.at(-1)[0].where).toEqual({ tenantId: 'tenant-b' });
    expect(h.prisma.infoSource.create.mock.calls[0][0].data).toMatchObject({ tenantId: 'tenant-b', createdBy: 'admin-b', inOpening: true });
  });

  it('maps a duplicate subscription to a clear conflict rather than a database error', async () => {
    await expect(h.service.create(tenant, manager, { url: 'https://news.example.com/feed', kind: 'feed' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('invalidates pending refresh claims when a source is edited or disabled', async () => {
    h.rows.set('source-a', source({ refreshToken: 'previous-owner', refreshLeaseUntil: new Date(Date.now() + 30_000) }));
    const result = await h.service.update(tenant, manager, 'source-a', { enabled: false, name: ' Updated ' });
    expect(result).toMatchObject({ enabled: false, name: 'Updated', refreshing: false });
    expect(h.rows.get('source-a')).toMatchObject({ configVersion: 2, refreshToken: null, refreshLeaseUntil: null });
    expect(h.prisma.infoSource.updateMany.mock.calls[0][0].where).toEqual({ id: 'source-a', tenantId: tenant });
  });

  it('builds an opening digest using only enabled/opening sources and sanitizes cached data', async () => {
    h.rows.set('source-a', source({ lastError: 'Cached copy is stale', snapshot: [entry, { ...entry, id: 'duplicate' }, { ...entry, url: 'javascript:alert(1)' }, { id: 'clean', url: 'https://news.example.com/clean', title: '<script>hidden</script><b>Clean</b>', summary: 'a'.repeat(900), publishedAt: 'not-a-date', mediaUrl: 'https://media.example.com/audio.mp3', mediaKind: 'audio' }] }));
    h.rows.set('disabled', source({ id: 'disabled', enabled: false, snapshot: [{ ...entry, url: 'https://news.example.com/disabled' }] }));
    h.rows.set('hidden', source({ id: 'hidden', inOpening: false }));
    h.rows.set('foreign', source({ id: 'foreign', tenantId: 'tenant-b' }));
    const digest = await h.service.digest(tenant);
    expect(digest).toMatchObject({ sourceCount: 1, failedSources: 1 });
    expect(digest.items).toHaveLength(2);
    expect(digest.items[0]).toMatchObject({ sourceId: 'source-a', sourceName: 'News source', stale: true });
    expect(digest.items[1]).toMatchObject({ title: 'Clean', publishedAt: null, mediaKind: 'audio' });
    expect(digest.items[1].summary).toHaveLength(600);
  });

  it('preserves the last successful snapshot on refresh errors and schedules bounded retry', async () => {
    h.fetcher.fetch.mockRejectedValueOnce(new Error('network private-provider-password'));
    const previous = structuredClone(h.rows.get('source-a'));
    const result = await h.service.refresh(tenant, manager, 'source-a');
    expect(result.items[0].title).toBe(entry.title);
    expect(result.lastError).not.toContain('private-provider-password');
    const row = h.rows.get('source-a')!;
    expect(row.snapshot).toEqual(previous.snapshot);
    expect(row.lastFetchedAt).toEqual(previous.lastFetchedAt);
    expect(row.refreshToken).toBeNull();
    expect(row.nextRefreshAt.getTime()).toBeGreaterThan(Date.now() + 19 * 60_000);
  });

  it('retains snapshot/title on 304 while updating successful freshness and validators', async () => {
    h.fetcher.fetch.mockResolvedValueOnce({ ...fetched(), title: '', entries: [], etag: 'W/"new-validator"', notModified: true } as any);
    await h.service.refresh(tenant, manager, 'source-a');
    const row = h.rows.get('source-a')!;
    expect(row.snapshot).toEqual([entry]); expect(row.feedTitle).toBe('Cached feed');
    expect(row.etag).toBe('W/"new-validator"'); expect(row.lastError).toBeNull();
    expect(row.lastFetchedAt.getTime()).toBeGreaterThan(Date.now() - 1_000);
    expect(h.fetcher.fetch).toHaveBeenCalledWith('https://news.example.com/feed', { etag: '"old"', lastModified: null });
  });

  it('does not overwrite source edits with an old in-flight successful refresh', async () => {
    let resolveFetch!: (result: ReturnType<typeof fetched>) => void;
    h.fetcher.fetch.mockReturnValueOnce(new Promise(resolve => { resolveFetch = resolve; }));
    const pending = h.service.refresh(tenant, manager, 'source-a');
    await vi.waitFor(() => expect(h.fetcher.fetch).toHaveBeenCalledOnce());
    await h.service.update(tenant, manager, 'source-a', { enabled: false });
    resolveFetch(fetched());
    const result = await pending;
    expect(result.enabled).toBe(false); expect(result.items[0].title).toBe(entry.title);
    expect(h.rows.get('source-a')?.configVersion).toBe(2);
  });

  it('does not let an old failed refresh set errors on a new lease owner', async () => {
    let rejectFetch!: (error: Error) => void;
    h.fetcher.fetch.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectFetch = reject; }));
    const pending = h.service.refresh(tenant, manager, 'source-a');
    await vi.waitFor(() => expect(h.fetcher.fetch).toHaveBeenCalledOnce());
    const row = h.rows.get('source-a')!;
    row.refreshToken = 'new-refresh-owner'; row.lastError = null; row.snapshot = [{ ...entry, title: 'New owner snapshot' }];
    rejectFetch(new Error('old fetch failed'));
    await pending;
    expect(row.refreshToken).toBe('new-refresh-owner'); expect(row.lastError).toBeNull();
    expect(row.snapshot[0].title).toBe('New owner snapshot');
  });

  it('claims only one in-flight refresh across service instances', async () => {
    let resolveFetch!: (result: ReturnType<typeof fetched>) => void;
    h.fetcher.fetch.mockReturnValueOnce(new Promise(resolve => { resolveFetch = resolve; }));
    const peer = new InformationService(h.prisma, h.fetcher as any, h.http as any);
    const first = h.service.refresh(tenant, manager, 'source-a');
    await vi.waitFor(() => expect(h.fetcher.fetch).toHaveBeenCalledOnce());
    const second = await peer.refresh(tenant, manager, 'source-a');
    expect(second.refreshing).toBe(true); expect(h.fetcher.fetch).toHaveBeenCalledOnce();
    resolveFetch(fetched()); await first;
    expect(h.rows.get('source-a')?.snapshot[0].title).toBe('New cached title');
  });

  it('skips a stale queued row after a newer refresh already committed', async () => {
    const stale = structuredClone(h.rows.get('source-a'));
    const current = h.rows.get('source-a')!;
    current.lastFetchedAt = new Date(); current.nextRefreshAt = new Date(Date.now() + 20 * 60_000);
    h.prisma.infoSource.findMany.mockResolvedValueOnce([stale]);
    await h.service.refreshDue();
    expect(h.fetcher.fetch).not.toHaveBeenCalled();
    expect(current.refreshToken).toBeNull();
  });

  it('keeps background refresh concurrency at two and avoids overlapping interval rounds', async () => {
    h = harness(Array.from({ length: 5 }, (_, index) => source({ id: `source-${index}`, url: `https://news.example.com/${index}` })));
    let active = 0; let maximum = 0;
    h.fetcher.fetch.mockImplementation(async () => { active++; maximum = Math.max(maximum, active); await new Promise<void>(resolve => setImmediate(resolve)); active--; return fetched(); });
    const pending = h.service.refreshDue();
    await h.service.refreshDue();
    await pending;
    expect(h.prisma.infoSource.findMany).toHaveBeenCalledOnce();
    expect(h.fetcher.fetch).toHaveBeenCalledTimes(5); expect(maximum).toBe(2);
  });

  it('does not refresh disabled, non-feed or recently fetched subscriptions', async () => {
    h.rows.set('source-a', source({ enabled: false }));
    await expect(h.service.refresh(tenant, manager, 'source-a')).rejects.toThrow(/启用/);
    h.rows.set('source-a', source({ kind: 'link' })); await h.service.refresh(tenant, manager, 'source-a');
    h.rows.set('source-a', source({ lastFetchedAt: new Date() })); await h.service.refresh(tenant, manager, 'source-a');
    expect(h.fetcher.fetch).not.toHaveBeenCalled();
  });
});
