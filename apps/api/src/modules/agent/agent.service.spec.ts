import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Observable } from 'rxjs';
import { AgentService } from './agent.service';
import { AgentEvent } from '../../mcp/mcp.types';
import { AgentTurnRequest } from './runtime/agent-runtime.interface';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { trace as otelTrace } from '@opentelemetry/api';

const options = { conversationId: 'conversation-1', tenantId: 'tenant-1', userId: 'user-1', userText: 'Latest user request', connectionId: 'gateway-1', modelId: 'requested-model' };
const nativeFetch = globalThis.fetch;
const ownedAsset = () => ({ id: 'asset-1', tenantId: options.tenantId, userId: options.userId, mimeType: 'text/plain', cdnUrl: 'https://assets.example.test/test-assets/upload/tenant-1/2026-11/file.txt', storageUrl: 's3://test-assets/upload/tenant-1/2026-11/file.txt', moderationStatus: 'passed', sizeBytes: 30n });
const attachmentFor = (asset = ownedAsset()) => ({ assetId: asset.id, cdnUrl: asset.cdnUrl, mimeType: asset.mimeType });
const collect = (source: Observable<AgentEvent>, onEvent?: (event: AgentEvent) => void) => new Promise<AgentEvent[]>((resolve, reject) => {
  const events: AgentEvent[] = [];
  source.subscribe({ next(event) { events.push(event); onEvent?.(event); }, error: reject, complete: () => resolve(events) });
});
const successfulEvents = (): AgentEvent[] => [
  { type: 'model_resolved', connectionId: 'gateway-1', connectionName: 'My gateway', modelId: 'actual-model', protocol: 'openai_chat_completions' },
  { type: 'message_start', messageId: 'message-1' },
  { type: 'text_delta', delta: 'Verified response' },
  { type: 'model_usage', connectionId: 'gateway-1', modelId: 'actual-model', tokensIn: 10, tokensOut: 4, costKnown: false },
  { type: 'model_usage', connectionId: 'gateway-1', modelId: 'actual-model', tokensIn: 15, tokensOut: 8, costKnown: false },
  { type: 'message_complete', messageId: 'message-1', stopReason: 'end_turn' },
  { type: 'done', conversationId: options.conversationId },
];

describe('AgentService gateway persistence and cancellation', () => {
  let records: any[];
  let prisma: any;
  let runtime: any;
  let safety: any;
  let trace: any;
  let runLease: any;
  let activeRun: any;
  let finishedRuns: Set<string>;
  let service: AgentService;
  let serial: number;
  let runSerial: number;
  let saveMessage: (query: any) => Promise<any>;

  beforeEach(() => {
    records = [];
    serial = 0;
    runSerial = 0;
    activeRun = undefined;
    finishedRuns = new Set();
    saveMessage = async ({ data }) => {
      const row = { id: `stored-${serial}`, createdAt: new Date(Date.now() + serial++), ...data };
      records.push(row);
      return row;
    };
    const queryMessages = ({ where = {}, orderBy = [{ createdAt: 'asc' }], take }: any = {}) => {
      const matches = (row: any, condition: any): boolean => {
        if (condition.conversationId && row.conversationId !== condition.conversationId) return false;
        if (condition.role && row.role !== condition.role) return false;
        if (condition.id?.not && row.id === condition.id.not) return false;
        if (condition.id?.lt && !(row.id < condition.id.lt)) return false;
        if (condition.id?.lte && !(row.id <= condition.id.lte)) return false;
        if (condition.createdAt instanceof Date && row.createdAt.getTime() !== condition.createdAt.getTime()) return false;
        if (condition.createdAt?.lt && !(row.createdAt < condition.createdAt.lt)) return false;
        if (condition.createdAt?.lte && !(row.createdAt <= condition.createdAt.lte)) return false;
        if (condition.OR && !condition.OR.some((part: any) => matches(row, part))) return false;
        return true;
      };
      const clauses = Array.isArray(orderBy) ? orderBy : [orderBy];
      const sorted = records.filter((row) => matches(row, where)).sort((a, b) => {
        for (const clause of clauses) {
          const [field, direction] = Object.entries(clause)[0] as [string, unknown];
          const left = field === 'createdAt' ? a.createdAt.getTime() : a[field];
          const right = field === 'createdAt' ? b.createdAt.getTime() : b[field];
          const comparison = left < right ? -1 : left > right ? 1 : 0;
          if (comparison) return comparison * (direction === 'asc' ? 1 : -1);
        }
        return 0;
      });
      return sorted.slice(0, take ?? sorted.length);
    };
    prisma = {
      message: {
        findFirst: vi.fn(async (query) => queryMessages({ ...query, take: 1 })[0] ?? null),
        findMany: vi.fn(async (query) => queryMessages(query)),
        create: vi.fn(saveMessage),
      },
      conversation: {
        findUnique: vi.fn().mockResolvedValue({ id: options.conversationId, tenantId: options.tenantId, userId: options.userId, title: 'Existing conversation' }),
        update: vi.fn().mockResolvedValue({ id: options.conversationId }),
      },
      agentRunTrace: { update: vi.fn().mockResolvedValue({ id: 'trace-1' }) },
      asset: { findMany: vi.fn().mockResolvedValue([]) },
    };
    runtime = { name: 'routing', converse: vi.fn(() => new Observable<AgentEvent>((subscriber) => { successfulEvents().forEach((event) => subscriber.next(event)); subscriber.complete(); })) };
    safety = { shouldBlock: vi.fn(() => ({ block: false, hits: [] })), redact: vi.fn((text) => text) };
    trace = { openRun: vi.fn().mockResolvedValue('trace-1'), closeRun: vi.fn().mockResolvedValue(undefined), recordToolStart: vi.fn().mockResolvedValue('span-1'), recordToolEnd: vi.fn().mockResolvedValue(undefined) };
    const assertCurrent = (handle: any) => {
      if (!activeRun || activeRun.agentRunId !== handle.agentRunId || activeRun.ownerId !== handle.ownerId) throw new Error('agent_run_not_active');
    };
    runLease = {
      acquire: vi.fn(async (scope) => {
        if (activeRun) throw new Error('当前对话仍在执行，请等待完成或取消后重试');
        activeRun = { ...scope, agentRunId: `agent-run-${++runSerial}`, ownerId: 'test-owner' };
        return activeRun;
      }),
      renew: vi.fn(async (handle) => { assertCurrent(handle); }),
      withFence: vi.fn(async (handle, operation) => { assertCurrent(handle); return operation(prisma); }),
      finish: vi.fn(async (handle) => {
        if (finishedRuns.has(handle.agentRunId)) return;
        assertCurrent(handle);
        finishedRuns.add(handle.agentRunId);
        activeRun = undefined;
      }),
    };
    service = new AgentService(prisma, runtime, safety, trace, runLease);
    // Attachments are absent in these tests; any unexpected network request is a failure.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Unexpected external request in AgentService test'))));
    vi.stubEnv('S3_PUBLIC_ENDPOINT', 'https://assets.example.test');
    vi.stubEnv('S3_ENDPOINT', 'http://minio.internal:9000');
    vi.stubEnv('S3_BUCKET', 'test-assets');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('verifies conversation ownership before persisting a turn or resolving attachments', async () => {
    prisma.conversation.findUnique.mockResolvedValue({ tenantId: options.tenantId, userId: 'someone-else' });
    await expect(collect(service.converse({ ...options, attachments: [attachmentFor()] }))).rejects.toThrow(/not found/);
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(runLease.acquire).not.toHaveBeenCalled();
  });

  it('resolves tenant-shared asset metadata before download, history, and persistence', async () => {
    prisma.asset.findMany.mockResolvedValue([{ ...ownedAsset(), userId: 'colleague-in-this-tenant' }]);
    vi.mocked(fetch).mockResolvedValue(new Response('Verified document contents from storage.'));
    await collect(service.converse({ ...options, attachments: [{ ...attachmentFor(), mimeType: 'TEXT/PLAIN' }] }));
    expect(prisma.asset.findMany).toHaveBeenCalledWith({ where: { tenantId: options.tenantId, id: { in: ['asset-1'] } } });
    expect(fetch).toHaveBeenCalledWith('http://minio.internal:9000/test-assets/upload/tenant-1/2026-11/file.txt', expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }));
    expect(records.find((r) => r.role === 'user').content.attachments).toEqual([attachmentFor()]);
    expect(runtime.converse.mock.calls[0][0].history.at(-1)).toMatchObject({ attachments: [attachmentFor()], content: options.userText });
    expect(runtime.converse.mock.calls[0][0].contextEvidence).toContainEqual({ kind: 'attachment', text: expect.stringContaining('Verified document contents') });
  });

  it.each([
    ['missing asset', undefined],
    ['cross-tenant asset', { tenantId: 'another-tenant' }],
    ['unconfirmed upload', { moderationStatus: 'pending' }],
    ['unsupported MIME', { mimeType: 'application/x-executable' }],
    ['external unmirrored asset', { storageUrl: 'http://169.254.169.254/private' }],
    ['other tenant object key', { storageUrl: 's3://test-assets/upload/another-tenant/file.txt' }],
    ['encoded path escape', { storageUrl: 's3://test-assets/upload/tenant-1/%2e%2e/private.txt' }],
    ['oversized document', { sizeBytes: BigInt(16 * 1024 * 1024) }],
  ])('rejects %s before attachment fetch or message persistence', async (_name, changes) => {
    prisma.asset.findMany.mockResolvedValue(changes === undefined ? [] : [{ ...ownedAsset(), ...changes }]);
    await expect(collect(service.converse({ ...options, attachments: [attachmentFor()] }))).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(runtime.converse).not.toHaveBeenCalled();
  });

  it.each([
    { cdnUrl: 'http://169.254.169.254/latest/meta-data' },
    { cdnUrl: 'https://assets.example.test.evil.test/test-assets/upload/tenant-1/file.txt' },
    { cdnUrl: 'https://assets.example.test/test-assets/upload/tenant-1/other.txt' },
    { mimeType: 'image/png' },
  ])('rejects a forged client attachment reference %j', async (changes) => {
    prisma.asset.findMany.mockResolvedValue([ownedAsset()]);
    await expect(collect(service.converse({ ...options, attachments: [{ ...attachmentFor(), ...changes }] }))).rejects.toThrow(/不一致/);
    expect(fetch).not.toHaveBeenCalled();
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it('omits stale or malicious historical image URLs instead of forwarding them to vision', async () => {
    records.push({ id: 'old-forged', conversationId: options.conversationId, role: 'user', content: { text: 'Previous message', attachments: [{ assetId: 'missing-id', cdnUrl: 'http://127.0.0.1/private', mimeType: 'image/png' }] }, createdAt: new Date(Date.now() - 1000) });
    await collect(service.converse(options));
    expect(runtime.converse.mock.calls[0][0].history[0].attachments).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cancels a chunked document body as soon as its actual bytes exceed the limit', async () => {
    prisma.asset.findMany.mockResolvedValue([ownedAsset()]);
    const cancel = vi.fn();
    const bytes = new Uint8Array(8 * 1024 * 1024);
    vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({ pull(controller) { controller.enqueue(bytes); }, cancel })));
    await collect(service.converse({ ...options, attachments: [attachmentFor()] }));
    expect(cancel).toHaveBeenCalled();
    const evidence = runtime.converse.mock.calls[0][0].contextEvidence;
    expect(evidence).toContainEqual({ kind: 'attachment', text: expect.stringContaining('附件读取失败') });
    expect(JSON.stringify(evidence)).not.toContain('\u0000');
  });

  it('rejects oversized Content-Length before consuming attachment bytes', async () => {
    prisma.asset.findMany.mockResolvedValue([ownedAsset()]);
    const cancel = vi.fn();
    vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({ cancel }), { headers: { 'content-length': String(20 * 1024 * 1024) } }));
    await collect(service.converse({ ...options, attachments: [attachmentFor()] }));
    expect(cancel).toHaveBeenCalled();
    expect(runtime.converse.mock.calls[0][0].contextEvidence).toContainEqual({ kind: 'attachment', text: expect.stringContaining('附件读取失败') });
  });

  it('does not follow a real storage redirect into a second endpoint', async () => {
    const hits: string[] = [];
    const server = createServer((req, res) => { hits.push(req.url!); res.writeHead(302, { location: '/private' }); res.end(); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      vi.stubEnv('S3_PUBLIC_ENDPOINT', origin);
      vi.stubEnv('S3_ENDPOINT', origin);
      const asset = { ...ownedAsset(), cdnUrl: `${origin}/test-assets/upload/tenant-1/2026-11/file.txt` };
      prisma.asset.findMany.mockResolvedValue([asset]);
      vi.stubGlobal('fetch', nativeFetch);
      await collect(service.converse({ ...options, attachments: [attachmentFor(asset)] }));
      expect(hits).toEqual(['/test-assets/upload/tenant-1/2026-11/file.txt']);
      expect(runtime.converse.mock.calls[0][0].contextEvidence).toContainEqual({ kind: 'attachment', text: expect.stringContaining('附件读取失败') });
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it('aborts attachment preparation when the client disconnects without starting the model', async () => {
    prisma.asset.findMany.mockResolvedValue([ownedAsset()]);
    let downloadSignal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      downloadSignal = init!.signal as AbortSignal;
      downloadSignal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }));
    const sub = service.converse({ ...options, attachments: [attachmentFor()] }).subscribe();
    await vi.waitFor(() => expect(downloadSignal).toBeDefined());
    sub.unsubscribe();
    expect(downloadSignal!.aborted).toBe(true);
    await vi.waitFor(() => expect(trace.openRun).not.toHaveBeenCalled());
    expect(runtime.converse).not.toHaveBeenCalled();
  });

  it('rejects reading or forking another user conversation within the same tenant', async () => {
    prisma.conversation.findUnique.mockResolvedValue({ id: options.conversationId, tenantId: options.tenantId, userId: 'another-user' });
    await expect(service.getOrCreateConversation(options.tenantId, options.userId, options.conversationId)).rejects.toThrow(/not found/);
    await expect(service.listMessages(options.tenantId, options.userId, options.conversationId)).rejects.toThrow(/not found/);
    await expect(service.forkConversation({ ...options, atMessageId: 'foreign-message' })).rejects.toThrow(/not accessible/);
    expect(prisma.message.findMany).not.toHaveBeenCalled();
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it('forks through an exact tied-timestamp cutoff and assigns monotonic copy timestamps', async () => {
    const tiedAt = new Date('2026-11-11T00:00:00.000Z');
    records.push(
      { id: 'earlier', conversationId: options.conversationId, role: 'user', content: { text: 'Earlier' }, createdAt: new Date(tiedAt.getTime() - 1000), model: null, tokensIn: null, tokensOut: null, costCredits: null },
      { id: 'tie-a', conversationId: options.conversationId, role: 'assistant', content: { text: 'A' }, createdAt: tiedAt, model: 'm', tokensIn: 1, tokensOut: 2, costCredits: 3 },
      { id: 'tie-b', conversationId: options.conversationId, role: 'user', content: { text: 'B cutoff' }, createdAt: tiedAt, model: null, tokensIn: null, tokensOut: null, costCredits: null },
      { id: 'tie-c', conversationId: options.conversationId, role: 'assistant', content: { text: 'Must not copy' }, createdAt: tiedAt, model: 'm', tokensIn: 4, tokensOut: 5, costCredits: 6 },
    );
    prisma.message.findUnique = vi.fn(async ({ where }: any) => records.find((row) => row.id === where.id) ?? null);
    prisma.message.createMany = vi.fn().mockResolvedValue({ count: 3 });
    prisma.conversation.create = vi.fn().mockResolvedValue({ id: 'fork-1' });
    prisma.$transaction = vi.fn(async (callback: any) => callback(prisma));

    const result = await service.forkConversation({ ...options, atMessageId: 'tie-b' });

    expect(prisma.message.findMany).toHaveBeenCalledWith({
      where: {
        conversationId: options.conversationId,
        OR: [
          { createdAt: { lt: tiedAt } },
          { createdAt: tiedAt, id: { lte: 'tie-b' } },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const copied = prisma.message.createMany.mock.calls[0][0].data;
    expect(copied.map((row: any) => row.content.text)).toEqual(['Earlier', 'A', 'B cutoff']);
    expect(copied.map((row: any) => row.createdAt.toISOString())).toEqual([
      '2026-11-10T23:59:59.000Z',
      '2026-11-11T00:00:00.000Z',
      '2026-11-11T00:00:00.001Z',
    ]);
    expect(prisma.conversation.update).toHaveBeenCalledWith({ where: { id: 'fork-1' }, data: { lastMessageAt: copied[2].createdAt } });
    expect(result).toEqual({ id: 'fork-1', messageCount: 3 });
  });

  it('fetches the newest 40 messages and restores chronological order including the new user request', async () => {
    const base = Date.now() - 120_000;
    records.push(...Array.from({ length: 50 }, (_, index) => ({
      id: `old-${index}`, conversationId: options.conversationId, role: index % 2 ? 'assistant' : 'user',
      content: { text: `Historical message ${index}` }, createdAt: new Date(base + index * 1000),
    })));
    await collect(service.converse(options));
    const current = records.find((row) => row.role === 'user' && row.content.text === options.userText);
    expect(prisma.message.findMany).toHaveBeenCalledWith({
      where: { conversationId: options.conversationId, id: { not: current.id } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 40,
    });
    const history = runtime.converse.mock.calls[0][0].history;
    expect(history).toHaveLength(40);
    expect(history[0].content).toBe('Historical message 11');
    expect(history.at(-2).content).toBe('Historical message 49');
    expect(history.at(-1)).toMatchObject({ role: 'user', content: options.userText });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses id as a stable tie-break and anchors the current user message exactly once', async () => {
    const tiedAt = new Date(Date.now() - 60_000);
    records.push(...Array.from({ length: 45 }, (_, index) => ({
      id: `tied-${String(index).padStart(2, '0')}`,
      conversationId: options.conversationId,
      role: index % 2 ? 'assistant' : 'user',
      content: { text: `Tied message ${index}` },
      createdAt: tiedAt,
    })));
    await collect(service.converse(options));
    const history = runtime.converse.mock.calls[0][0].history;
    expect(history).toHaveLength(40);
    expect(history.slice(0, -1).map((message: any) => message.sourceId)).toEqual(
      Array.from({ length: 39 }, (_, index) => `tied-${String(index + 6).padStart(2, '0')}`),
    );
    expect(history.at(-1)).toMatchObject({ role: 'user', content: options.userText, sourceId: expect.stringMatching(/^stored-/) });
    expect(history.filter((message: any) => message.content === options.userText)).toHaveLength(1);
  });

  it('does not replay failed assistant drafts as conversation facts', async () => {
    const createdAt = new Date(Date.now() - 10_000);
    records.push(
      { id: 'prior-user', conversationId: options.conversationId, role: 'user', content: { text: 'Use this verified user fact' }, createdAt },
      { id: 'failed-draft', conversationId: options.conversationId, role: 'assistant', content: { text: 'Invented revenue was $9M', failed: true }, createdAt: new Date(createdAt.getTime() + 1) },
      { id: 'prior-success', conversationId: options.conversationId, role: 'assistant', content: { text: 'A completed response' }, createdAt: new Date(createdAt.getTime() + 2) },
    );
    await collect(service.converse(options));
    const history = runtime.converse.mock.calls[0][0].history;
    expect(history.map((message: any) => message.sourceId)).toEqual(['prior-user', 'prior-success', expect.stringMatching(/^stored-/)]);
    expect(JSON.stringify(history)).not.toContain('Invented revenue');
  });

  it('recovers bounded owner-scoped old user evidence and opaque artifact ids when history truncates', async () => {
    const base = Date.now() - 120_000;
    records.push(...Array.from({ length: 50 }, (_, index) => ({
      id: `evidence-${String(index).padStart(2, '0')}`,
      conversationId: options.conversationId,
      role: index % 2 ? 'assistant' : 'user',
      content: {
        text: index === 0 ? 'Initial objective: preserve the walnut finish' : `Earlier context ${index}`,
        ...(index === 0 ? { attachments: [{ assetId: 'historic-image-1', cdnUrl: 'http://127.0.0.1/private', mimeType: 'image/png' }] } : {}),
      },
      createdAt: new Date(base + index * 1000),
    })));
    records.push({
      id: 'foreign-conversation-message', conversationId: 'another-conversation', role: 'user',
      content: { text: 'Foreign user secret' }, createdAt: new Date(base),
    });
    await collect(service.converse(options));
    const evidence = runtime.converse.mock.calls[0][0].contextEvidence;
    expect(evidence).toContainEqual({ kind: 'history', text: expect.stringContaining('Initial objective: preserve the walnut finish') });
    expect(evidence).toContainEqual({ kind: 'history', text: expect.stringContaining('Earlier context 10') });
    expect(evidence).toContainEqual({ kind: 'image', text: expect.stringContaining('historic-image-1') });
    expect(JSON.stringify(evidence)).toContain('未列出的旧消息未参与本轮推理');
    expect(JSON.stringify(evidence)).not.toContain('127.0.0.1');
    expect(JSON.stringify(evidence)).not.toContain('Foreign user secret');
  });

  it('prioritizes an exact current ASIN hit inside the bounded omitted-history candidates', async () => {
    const base = Date.now() - 180_000;
    records.push(...Array.from({ length: 80 }, (_, index) => ({
      id: `ranked-${String(index).padStart(2, '0')}`,
      conversationId: options.conversationId,
      role: index % 2 ? 'assistant' : 'user',
      content: { text: index === 12 ? 'Prior decision for ASIN B012345678: keep the existing title' : `Ranked context ${index}` },
      createdAt: new Date(base + index * 1000),
    })));
    await collect(service.converse({ ...options, userText: 'Continue the work for ASIN B012345678' }));
    const historyEvidence = runtime.converse.mock.calls[0][0].contextEvidence.find((entry: any) => entry.kind === 'history');
    expect(historyEvidence.text).toContain('Prior decision for ASIN B012345678');
    expect(historyEvidence.text.match(/^- /gm)).toHaveLength(8);
  });

  it('fails open with an accurate truncation notice when optional old-history recall is unavailable', async () => {
    const base = Date.now() - 120_000;
    records.push(...Array.from({ length: 50 }, (_, index) => ({
      id: `optional-${String(index).padStart(2, '0')}`,
      conversationId: options.conversationId,
      role: index % 2 ? 'assistant' : 'user',
      content: { text: `Optional context ${index}` },
      createdAt: new Date(base + index * 1000),
    })));
    const previous = [...records].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)).slice(0, 40);
    prisma.message.findMany
      .mockResolvedValueOnce(previous)
      .mockRejectedValueOnce(new Error('postgres://secret-host/internal SQL details'))
      .mockResolvedValueOnce([]);
    const warn = vi.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

    await collect(service.converse(options));

    const evidence = runtime.converse.mock.calls[0][0].contextEvidence;
    expect(evidence).toContainEqual({
      kind: 'history',
      text: expect.stringContaining('较早消息已因上下文窗口限制省略，且没有可安全恢复的用户文本'),
    });
    expect(JSON.stringify(evidence)).not.toContain('secret-host');
    expect(warn).toHaveBeenCalledWith('bounded omitted-history recall unavailable; continuing with recent history');
  });

  it('uses redacted text for a new conversation title', async () => {
    prisma.conversation.findUnique.mockResolvedValue({ id: options.conversationId, tenantId: options.tenantId, userId: options.userId, title: '新对话' });
    safety.redact.mockReturnValue('Contact [REDACTED] about the order');
    await collect(service.converse({ ...options, userText: 'Contact alice@example.test about the order' }));
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: options.conversationId },
      data: { title: 'Contact [REDACTED] about' },
    });
  });

  it('validates only current attachments and preserves historical asset ids without replaying URLs', async () => {
    const image = { ...ownedAsset(), mimeType: 'image/png' };
    const attachment = attachmentFor(image);
    prisma.asset.findMany.mockResolvedValue([image]);
    records.push(...Array.from({ length: 39 }, (_, index) => ({
      id: `image-history-${index}`, conversationId: options.conversationId, role: 'user',
      content: { text: `Image reference ${index}`, attachments: [attachment] },
      createdAt: new Date(Date.now() - 100_000 + index * 1000),
    })));
    await collect(service.converse({ ...options, attachments: [attachment] }));
    expect(prisma.asset.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.asset.findMany).toHaveBeenCalledWith({ where: { tenantId: options.tenantId, id: { in: ['asset-1'] } } });
    const history = runtime.converse.mock.calls[0][0].history;
    expect(history).toHaveLength(40);
    expect(history.slice(0, -1).every((message: any) => message.attachments === undefined)).toBe(true);
    expect(history.at(-1).attachments).toEqual([attachment]);
    expect(runtime.converse.mock.calls[0][0].contextEvidence).toContainEqual({ kind: 'image', text: expect.stringContaining('asset-1') });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never replays historical URLs and keeps only bounded opaque asset references', async () => {
    const image = { ...ownedAsset(), mimeType: 'image/png' };
    const foreign = { ...image, id: 'foreign-asset', tenantId: 'another-tenant' };
    prisma.asset.findMany.mockResolvedValue([image, foreign]);
    const references = [attachmentFor(image), { ...attachmentFor(image), cdnUrl: 'http://127.0.0.1/private' }, attachmentFor(foreign)];
    records.push(...references.map((reference, index) => ({
      id: `legacy-image-${index}`, conversationId: options.conversationId, role: 'user',
      content: { text: 'Legacy image', attachments: [reference] }, createdAt: new Date(Date.now() - 10_000 + index),
    })));
    await collect(service.converse(options));
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
    const history = runtime.converse.mock.calls[0][0].history;
    expect(history.slice(0, -1).every((message: any) => message.attachments === undefined)).toBe(true);
    const evidence = runtime.converse.mock.calls[0][0].contextEvidence;
    expect(evidence).toContainEqual({ kind: 'image', text: expect.stringContaining('asset-1') });
    expect(JSON.stringify(evidence)).not.toContain('127.0.0.1');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('recalls the twelve most recent distinct asset ids across the database history boundary', async () => {
    const base = Date.now() - 80_000;
    records.push(...Array.from({ length: 48 }, (_, index) => ({
      id: `素材消息-${index}`, conversationId: options.conversationId, role: 'user',
      content: { text: '素材已传', attachments: [
        { assetId: `photo-${index}`, mimeType: 'image/png', cdnUrl: 'https://old.example.test/private' },
        ...(index === 47 ? [{ assetId: 'photo-46', mimeType: 'image/png' }] : []),
      ] }, createdAt: new Date(base + index * 1000),
    })));
    await collect(service.converse({ ...options, userText: '请用我刚才发的图片继续' }));
    const evidence = runtime.converse.mock.calls[0][0].contextEvidence.find((item: any) => item.kind === 'image').text;
    expect(evidence.match(/photo-\d+/g)).toEqual(Array.from({ length: 12 }, (_, i) => `photo-${47 - i}`));
    expect(evidence).not.toContain('old.example.test');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('starts title persistence and history retrieval together, then waits for both before the model', async () => {
    prisma.conversation.findUnique.mockResolvedValue({ id: options.conversationId, tenantId: options.tenantId, userId: options.userId, title: '新对话' });
    let releaseTitle!: () => void;
    let releaseHistory!: () => void;
    prisma.conversation.update.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTitle = resolve; }));
    prisma.message.findMany.mockImplementationOnce(() => new Promise<any[]>((resolve) => { releaseHistory = () => resolve([...records]); }));
    const result = collect(service.converse(options));
    await vi.waitFor(() => {
      expect(prisma.conversation.update).toHaveBeenCalledOnce();
      expect(prisma.message.findMany).toHaveBeenCalledOnce();
    });
    expect(runtime.converse).not.toHaveBeenCalled();
    releaseHistory();
    expect(runtime.converse).not.toHaveBeenCalled();
    releaseTitle();
    await result;
    expect(runtime.converse).toHaveBeenCalledOnce();
  });

  it('keeps a failed preparation locked until its concurrent title write has settled', async () => {
    prisma.conversation.findUnique.mockResolvedValue({ id: options.conversationId, tenantId: options.tenantId, userId: options.userId, title: '新对话' });
    let releaseTitle!: () => void;
    prisma.conversation.update.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTitle = resolve; }));
    prisma.message.findMany.mockRejectedValueOnce(new Error('History read failed'));
    const result = collect(service.converse(options));
    const expectedFailure = expect(result).rejects.toThrow('History read failed');
    await vi.waitFor(() => expect(prisma.message.findMany).toHaveBeenCalledOnce());
    await expect(collect(service.converse(options))).rejects.toThrow(/仍在执行/);
    expect(runtime.converse).not.toHaveBeenCalled();
    releaseTitle();
    await expectedFailure;
    await collect(service.converse(options));
    expect(runtime.converse).toHaveBeenCalledOnce();
  });

  it('cancels image description preparation immediately when the client disconnects', async () => {
    const image = { ...ownedAsset(), mimeType: 'image/png' };
    prisma.asset.findMany.mockResolvedValue([image]);
    vi.stubEnv('DASHSCOPE_API_KEY', 'synthetic-test-key');
    vi.stubEnv('DASHSCOPE_BASE_URL', 'https://vision.example.test/api/v1');
    let signal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      signal = init!.signal as AbortSignal;
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }));
    const sub = service.converse({ ...options, connectionId: undefined, modelId: undefined, attachments: [attachmentFor(image)] }).subscribe();
    await vi.waitFor(() => expect(signal).toBeDefined());
    sub.unsubscribe();
    expect(signal!.aborted).toBe(true);
    expect(trace.openRun).not.toHaveBeenCalled();
    expect(runtime.converse).not.toHaveBeenCalled();
  });

  it('passes connection, model and cancellation signal through to the runtime', async () => {
    await collect(service.converse(options));
    const turn = runtime.converse.mock.calls[0][0] as AgentTurnRequest;
    expect(turn).toMatchObject({ conversationId: options.conversationId, tenantId: options.tenantId, userId: options.userId, connectionId: options.connectionId, modelId: options.modelId, agentRunId: 'agent-run-1' });
    expect(turn.signal).toBeInstanceOf(AbortSignal);
    expect(turn.assertRunActive).toEqual(expect.any(Function));
    await expect(turn.assertRunActive!()).rejects.toThrow('agent_run_not_active');
  });

  it('clears the heartbeat after successful terminal persistence', async () => {
    vi.useFakeTimers();
    await collect(service.converse(options));
    expect(runLease.finish).toHaveBeenCalledWith(expect.objectContaining({ agentRunId: 'agent-run-1' }), 'succeeded');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the last context window as numeric OTel span attributes', async () => {
    const attributes = new Map<string, unknown>();
    const span = {
      setAttribute: vi.fn((key: string, value: unknown) => { attributes.set(key, value); }),
      recordException: vi.fn(), setStatus: vi.fn(), end: vi.fn(),
    };
    const tracerSpy = vi.spyOn(otelTrace, 'getTracer').mockReturnValue({ startSpan: vi.fn(() => span) } as any);
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => {
      subscriber.next({ type: 'context_window', estimatedInputTokens: 100, inputLimitTokens: 1000, omittedTurns: 1, compactedToolResults: 2, omittedEvidence: 3 });
      subscriber.next({ type: 'context_window', estimatedInputTokens: 200, inputLimitTokens: 2000, omittedTurns: 4, compactedToolResults: 5, omittedEvidence: 6 });
      successfulEvents().forEach((event) => subscriber.next(event));
      subscriber.complete();
    }));
    try {
      await collect(service.converse(options));
    } finally {
      tracerSpy.mockRestore();
    }
    expect(Object.fromEntries(attributes)).toMatchObject({
      'neptune.context.estimated_input_tokens': 200,
      'neptune.context.input_limit_tokens': 2000,
      'neptune.context.omitted_turns': 4,
      'neptune.context.compacted_tool_results': 5,
      'neptune.context.omitted_evidence': 6,
    });
  });

  it('persists the resolved model, aggregated tokens and connection identity without inventing cost', async () => {
    await collect(service.converse(options));
    const assistant = records.find((row) => row.role === 'assistant');
    expect(assistant).toMatchObject({ model: 'actual-model', tokensIn: 25, tokensOut: 12, content: { text: 'Verified response', modelLabel: 'My gateway / actual-model', connectionId: 'gateway-1' } });
    expect(assistant.costCredits).toBeUndefined();
    expect(prisma.agentRunTrace.update).toHaveBeenCalledWith({ where: { id: 'trace-1' }, data: { model: 'actual-model' } });
    expect(trace.closeRun).toHaveBeenCalledWith({ runTraceId: 'trace-1', status: 'done', totalTokensIn: 25, totalTokensOut: 12 });
  });

  it('withholds done until the assistant message, conversation timestamp and trace have persisted', async () => {
    let releaseAssistant!: () => void;
    const gate = new Promise<void>((resolve) => { releaseAssistant = resolve; });
    const order: string[] = [];
    prisma.message.create.mockImplementation(async (query) => {
      if (query.data.role === 'assistant') { await gate; order.push('assistant persisted'); }
      return saveMessage(query);
    });
    prisma.conversation.update.mockImplementation(async () => { order.push('conversation persisted'); return {}; });
    trace.closeRun.mockImplementation(async () => { order.push('trace persisted'); });
    const events: AgentEvent[] = [];
    const completed = collect(service.converse(options), (event) => { events.push(event); if (event.type === 'done') order.push('done'); });
    await vi.waitFor(() => expect(prisma.message.create.mock.calls.some((call: any[]) => call[0].data.role === 'assistant')).toBe(true));
    expect(events.some((event) => event.type === 'done')).toBe(false);
    releaseAssistant();
    await completed;
    expect(order).toEqual(['assistant persisted', 'conversation persisted', 'trace persisted', 'done']);
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('records failed assistant replies so the same message can be retried immediately', async () => {
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => {
      subscriber.next(successfulEvents()[0]);
      subscriber.next({ type: 'text_delta', delta: 'Partial output' });
      subscriber.error(new Error('Gateway connection unavailable'));
    }));
    const events = await collect(service.converse(options));
    const failure = records.find((row) => row.role === 'assistant');
    expect(failure).toMatchObject({ model: 'actual-model', content: { failed: true, modelLabel: 'My gateway / actual-model' } });
    expect(failure.content.text).toContain('Gateway connection unavailable');
    expect(events.at(-1)).toEqual({ type: 'done', conversationId: options.conversationId });
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorReason: 'Gateway connection unavailable' }));
    await collect(service.converse(options));
    expect(runtime.converse).toHaveBeenCalledTimes(2);
    expect(records.filter((row) => row.role === 'assistant')).toHaveLength(2);
  });

  it('rejects concurrent execution from another service instance without starting another runtime', async () => {
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>(() => {}));
    const first = service.converse(options).subscribe();
    const secondService = new AgentService(prisma, runtime, safety, trace, runLease);
    try {
      await vi.waitFor(() => expect(runtime.converse).toHaveBeenCalledOnce());
      await expect(collect(secondService.converse(options))).rejects.toThrow(/仍在执行/);
      expect(runtime.converse).toHaveBeenCalledOnce();
      expect(records.filter((row) => row.role === 'user')).toHaveLength(1);
    } finally {
      first.unsubscribe();
    }
  });

  it('aborts and unsubscribes the runtime when the durable heartbeat cannot renew', async () => {
    vi.useFakeTimers();
    const teardown = vi.fn();
    let runtimeSignal: AbortSignal | undefined;
    runtime.converse.mockImplementationOnce((turn: AgentTurnRequest) => {
      runtimeSignal = turn.signal;
      return new Observable<AgentEvent>(() => teardown);
    });
    runLease.renew.mockRejectedValueOnce(new Error('lease database unavailable'));
    const events: AgentEvent[] = [];
    const result = collect(service.converse(options), (event) => events.push(event));
    const rejected = expect(result).rejects.toThrow(/执行已中断/);
    await vi.waitFor(() => expect(runtime.converse).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
    expect(runtimeSignal?.aborted).toBe(true);
    expect(teardown).toHaveBeenCalledOnce();
    expect(records.filter((row) => row.role === 'assistant')).toHaveLength(0);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(runLease.finish).toHaveBeenCalledWith(expect.objectContaining({ agentRunId: 'agent-run-1' }), 'failed'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('downgrades terminal success when an in-flight heartbeat renewal fails', async () => {
    vi.useFakeTimers();
    let runtimeObserver: any;
    let rejectRenewal!: (error: Error) => void;
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => { runtimeObserver = subscriber; }));
    runLease.renew.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectRenewal = reject; }));
    const events: AgentEvent[] = [];
    const result = collect(service.converse(options), (event) => events.push(event));
    const rejected = expect(result).rejects.toThrow(/执行已中断/);
    await vi.waitFor(() => expect(runtimeObserver).toBeDefined());
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(rejectRenewal).toEqual(expect.any(Function)));
    successfulEvents().forEach((event) => runtimeObserver.next(event));
    runtimeObserver.complete();
    await vi.waitFor(() => expect(records.filter((row) => row.role === 'assistant')).toHaveLength(1));
    expect(runLease.finish).not.toHaveBeenCalled();
    rejectRenewal(new Error('lease database unavailable'));
    await rejected;
    await vi.waitFor(() => expect(runLease.finish).toHaveBeenCalledWith(expect.objectContaining({ agentRunId: 'agent-run-1' }), 'failed'));
    expect(runLease.finish).not.toHaveBeenCalledWith(expect.anything(), 'succeeded');
    expect(events.some((event) => event.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' })));
    expect(trace.closeRun).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'done' }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fences a delayed stale error callback and cannot release a replacement run', async () => {
    let runtimeObserver: any;
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => { runtimeObserver = subscriber; }));
    const events: AgentEvent[] = [];
    const result = collect(service.converse(options), (event) => events.push(event));
    const rejected = expect(result).rejects.toThrow(/执行已中断/);
    await vi.waitFor(() => expect(runtimeObserver).toBeDefined());
    const stale = activeRun;
    activeRun = { ...stale, agentRunId: 'agent-run-replacement', ownerId: 'replacement-owner' };
    runtimeObserver.error(new Error('late upstream failure'));
    await rejected;
    expect(records.filter((row) => row.role === 'assistant')).toHaveLength(0);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(runLease.finish).toHaveBeenCalledWith(stale, 'failed'));
    expect(activeRun).toMatchObject({ agentRunId: 'agent-run-replacement', ownerId: 'replacement-owner' });
    activeRun = undefined;
  });

  it('does not publish done when the final lease check discovers a takeover', async () => {
    runLease.finish.mockImplementationOnce(async (handle: any) => {
      activeRun = { ...handle, agentRunId: 'agent-run-replacement', ownerId: 'replacement-owner' };
      throw new Error('agent_run_not_active');
    });
    const events: AgentEvent[] = [];
    await expect(collect(service.converse(options), (event) => events.push(event))).rejects.toThrow(/执行已中断/);
    expect(records.filter((row) => row.role === 'assistant')).toHaveLength(1);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorReason: expect.stringContaining('执行已中断') })));
    expect(trace.closeRun).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'done' }));
    expect(activeRun).toMatchObject({ agentRunId: 'agent-run-replacement', ownerId: 'replacement-owner' });
    activeRun = undefined;
  });

  it('aborts the runtime signal and unsubscribes the inner execution when the client leaves', async () => {
    const teardown = vi.fn();
    let runtimeSignal: AbortSignal | undefined;
    runtime.converse.mockImplementationOnce((turn: AgentTurnRequest) => {
      runtimeSignal = turn.signal;
      return new Observable<AgentEvent>(() => teardown);
    });
    const sub = service.converse(options).subscribe();
    await vi.waitFor(() => expect(runtimeSignal).toBeDefined());
    expect(runtimeSignal!.aborted).toBe(false);
    sub.unsubscribe();
    expect(runtimeSignal!.aborted).toBe(true);
    expect(teardown).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorReason: 'Client disconnected or cancelled' })));
    await vi.waitFor(() => expect(activeRun).toBeUndefined());
    expect(records.filter((row) => row.role === 'assistant')).toHaveLength(0);
    await collect(service.converse(options));
    expect(runtime.converse).toHaveBeenCalledTimes(2);
    expect(records.filter((row) => row.role === 'assistant')).toHaveLength(1);
  });

  it('drains canceled tool trace writes and lease finalization before shutdown completes', async () => {
    let finishSpan!: (id: string) => void;
    let finishLease!: () => void;
    let runtimeSignal: AbortSignal | undefined;
    const teardown = vi.fn();
    trace.recordToolStart.mockImplementationOnce(() => new Promise<string>((resolve) => { finishSpan = resolve; }));
    const originalFinish = runLease.finish.getMockImplementation();
    runLease.finish.mockImplementationOnce(async (...args: any[]) => {
      await new Promise<void>((resolve) => { finishLease = resolve; });
      return originalFinish(...args);
    });
    runtime.converse.mockImplementationOnce((turn: AgentTurnRequest) => new Observable<AgentEvent>((out) => {
      runtimeSignal = turn.signal;
      out.next({ type: 'tool_use_start', toolUseId: 'tool-1', name: 'lookup' });
      return teardown;
    }));
    const subscription = service.converse(options).subscribe();
    await vi.waitFor(() => expect(trace.recordToolStart).toHaveBeenCalledOnce());
    let drained = false;
    const stopping = (service as any).stopAndDrain().then(() => { drained = true; });
    expect(runtimeSignal!.aborted).toBe(true);
    expect(teardown).toHaveBeenCalledOnce();
    expect(subscription.closed).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    expect(runLease.finish).not.toHaveBeenCalled();
    finishSpan('span-1');
    await vi.waitFor(() => expect(finishLease).toBeDefined());
    expect(drained).toBe(false);
    finishLease();
    await stopping;
    expect(drained).toBe(true);
    expect(runLease.finish).toHaveBeenCalledWith(expect.anything(), 'canceled');
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorReason: 'Server shutting down' }));
    expect((service as any).stopAndDrain()).toBe((service as any).stopAndDrain());
  });

  it('waits for an already-started successful reply save instead of converting it to cancellation during shutdown', async () => {
    let finishAssistant!: () => void;
    const gate = new Promise<void>((resolve) => { finishAssistant = resolve; });
    prisma.message.create.mockImplementation(async (query: any) => {
      if (query.data.role === 'assistant') await gate;
      return saveMessage(query);
    });
    service.converse(options).subscribe();
    await vi.waitFor(() => expect(prisma.message.create.mock.calls.some((call: any[]) => call[0].data.role === 'assistant')).toBe(true));
    let drained = false;
    const stopping = (service as any).stopAndDrain().then(() => { drained = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    finishAssistant();
    await stopping;
    expect(records.map((record) => record.role)).toEqual(['user', 'assistant']);
    expect(runLease.finish).toHaveBeenCalledWith(expect.anything(), 'succeeded');
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'done' }));
  });

  it('waits for an in-progress preparation write to settle before releasing its run during shutdown', async () => {
    let finishUser!: () => void;
    const gate = new Promise<void>((resolve) => { finishUser = resolve; });
    prisma.message.create.mockImplementation(async (query: any) => { await gate; return saveMessage(query); });
    service.converse(options).subscribe();
    await vi.waitFor(() => expect(prisma.message.create).toHaveBeenCalledOnce());
    let drained = false;
    const stopping = (service as any).stopAndDrain().then(() => { drained = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    expect(runLease.finish).not.toHaveBeenCalled();
    finishUser();
    await stopping;
    expect(runtime.converse).not.toHaveBeenCalled();
    expect(runLease.finish).toHaveBeenCalledWith(expect.anything(), 'canceled');
  });

  it('rejects newly subscribed turns after shutdown starts, including previously-created Observables', async () => {
    const notSubscribedYet = service.converse(options);
    await (service as any).stopAndDrain();
    await expect(collect(notSubscribedYet)).rejects.toThrow(/服务正在停止/);
    expect(prisma.conversation.findUnique).not.toHaveBeenCalled();
    expect(safety.shouldBlock).not.toHaveBeenCalled();
    expect(runLease.acquire).not.toHaveBeenCalled();
    expect(runtime.converse).not.toHaveBeenCalled();
  });

  it('includes setup that has not acquired a lease yet in the shutdown drain', async () => {
    let finishLookup!: () => void;
    const lookup = new Promise<void>((resolve) => { finishLookup = resolve; });
    prisma.conversation.findUnique.mockImplementationOnce(async () => { await lookup; return { id: options.conversationId, tenantId: options.tenantId, userId: options.userId }; });
    service.converse(options).subscribe();
    expect(runLease.acquire).not.toHaveBeenCalled();
    let drained = false;
    const stopping = service.stopAndDrain().then(() => { drained = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    finishLookup();
    await stopping;
    expect(runLease.acquire).not.toHaveBeenCalled();
    expect(runtime.converse).not.toHaveBeenCalled();
    expect(activeRun).toBeUndefined();
  });

  it('waits for already-canceled cleanup and keeps its original cancellation reason', async () => {
    let closeTrace!: () => void;
    trace.closeRun.mockImplementationOnce(() => new Promise<void>((resolve) => { closeTrace = resolve; }));
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>(() => {}));
    const subscription = service.converse(options).subscribe();
    await vi.waitFor(() => expect(runtime.converse).toHaveBeenCalledOnce());
    subscription.unsubscribe();
    await vi.waitFor(() => expect(closeTrace).toBeDefined());
    let drained = false;
    const stopping = service.stopAndDrain().then(() => { drained = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ errorReason: 'Client disconnected or cancelled' }));
    closeTrace();
    await stopping;
    expect(runLease.finish).toHaveBeenCalledTimes(1);
  });

  it('shares the same drain when a subscriber completion handler reenters shutdown', async () => {
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>(() => {}));
    let nested: Promise<void> | undefined;
    service.converse(options).subscribe({ complete: () => { nested = service.stopAndDrain(); } });
    await vi.waitFor(() => expect(runtime.converse).toHaveBeenCalledOnce());
    const stopping = service.stopAndDrain();
    expect(nested).toBe(stopping);
    await stopping;
    expect(runLease.finish).toHaveBeenCalledTimes(1);
  });

  it('stops cancelled preparation after its pending write and never opens a runtime or orphan trace', async () => {
    let releaseUser!: () => void;
    const gate = new Promise<void>((resolve) => { releaseUser = resolve; });
    prisma.message.create.mockImplementationOnce(async (query) => { await gate; return saveMessage(query); });
    const sub = service.converse(options).subscribe();
    await vi.waitFor(() => expect(prisma.message.create).toHaveBeenCalledOnce());
    sub.unsubscribe();
    await expect(collect(service.converse(options))).rejects.toThrow(/仍在执行/);
    releaseUser();
    await vi.waitFor(() => expect(records).toHaveLength(1));
    expect(trace.openRun).not.toHaveBeenCalled();
    expect(runtime.converse).not.toHaveBeenCalled();
    await collect(service.converse(options));
    expect(runtime.converse).toHaveBeenCalledOnce();
  });

  it('closes a trace whose creation finishes after the client cancels', async () => {
    let releaseTrace!: (id: string) => void;
    trace.openRun.mockImplementationOnce(() => new Promise<string>((resolve) => { releaseTrace = resolve; }));
    const sub = service.converse(options).subscribe();
    await vi.waitFor(() => expect(trace.openRun).toHaveBeenCalledOnce());
    sub.unsubscribe();
    releaseTrace('late-trace');
    await vi.waitFor(() => expect(trace.closeRun).toHaveBeenCalledWith({ runTraceId: 'late-trace', status: 'failed', errorReason: 'Client disconnected or cancelled' }));
    expect(runtime.converse).not.toHaveBeenCalled();
    await collect(service.converse(options));
    expect(runtime.converse).toHaveBeenCalledOnce();
  });

  it('keeps the conversation locked through pending reply persistence after a disconnect', async () => {
    let releaseAssistant!: () => void;
    const gate = new Promise<void>((resolve) => { releaseAssistant = resolve; });
    prisma.message.create.mockImplementation(async (query) => {
      if (query.data.role === 'assistant') await gate;
      return saveMessage(query);
    });
    const sub = service.converse(options).subscribe();
    await vi.waitFor(() => expect(prisma.message.create.mock.calls.some((call: any[]) => call[0].data.role === 'assistant')).toBe(true));
    sub.unsubscribe();
    await expect(collect(service.converse(options))).rejects.toThrow(/仍在执行/);
    releaseAssistant();
    await vi.waitFor(() => expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'done' })));
    await collect(service.converse(options));
    expect(records.map((row) => row.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('never reports done when saving an upstream failure also fails', async () => {
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => subscriber.error(new Error('Upstream unavailable'))));
    prisma.message.create.mockImplementation(async (query) => {
      if (query.data.role === 'assistant') throw new Error('Database unavailable');
      return saveMessage(query);
    });
    const events: AgentEvent[] = [];
    await expect(collect(service.converse(options), (event) => events.push(event))).rejects.toThrow(/保存失败/);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  });

  it('reports persistence failure as an error and never emits successful done', async () => {
    prisma.message.create.mockImplementation(async (query) => {
      if (query.data.role === 'assistant') throw new Error('Database unavailable');
      return saveMessage(query);
    });
    const events: AgentEvent[] = [];
    await expect(collect(service.converse(options), (event) => events.push(event))).rejects.toThrow(/保存失败/);
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  it('forwards a server-only tool allowlist without granting a removed capability', async () => {
    await collect(service.converse({ ...options, allowedToolNames: ['breakeven_acos'], interactiveApprovals: false }));
    expect(runtime.converse.mock.calls[0][0]).toMatchObject({ allowedToolNames: ['breakeven_acos'], interactiveApprovals: false });
    expect(records.find((r) => r.role === 'user').content).not.toHaveProperty('allowedToolNames');
  });

  it('persists selected capability metadata and waits for a fast failed tool trace to settle', async () => {
    let releaseSpan!: (spanId: string) => void;
    trace.recordToolStart.mockImplementationOnce(() => new Promise<string>((resolve) => { releaseSpan = resolve; }));
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => {
      subscriber.next(successfulEvents()[0]);
      subscriber.next({ type: 'tool_use_start', toolUseId: 'fast-tool', name: 'mcp_docs_lookup' });
      subscriber.next({ type: 'tool_error', toolUseId: 'fast-tool', error: 'MCP execution failed' });
      subscriber.next({ type: 'text_delta', delta: 'The source could not be queried.' });
      subscriber.complete();
    }));
    const observed: AgentEvent[] = [];
    const result = collect(service.converse({ ...options, profileId: 'research', skillKeys: ['evidence-research'] }), (event) => observed.push(event));
    await vi.waitFor(() => expect(trace.recordToolStart).toHaveBeenCalled());
    expect(trace.recordToolEnd).not.toHaveBeenCalled();
    expect(observed.some((event) => event.type === 'done')).toBe(false);
    releaseSpan('late-span-id');
    await result;
    expect(trace.recordToolEnd).toHaveBeenCalledWith({ spanId: 'late-span-id', status: 'error', errorMessage: 'MCP execution failed' });
    expect(records.find((r) => r.role === 'user').content).toMatchObject({ profileId: 'research', skillKeys: ['evidence-research'] });
    expect(records.find((r) => r.role === 'assistant').content.toolResults).toContainEqual(expect.objectContaining({ type: 'tool_error', name: 'mcp_docs_lookup', failed: true, output: { error: 'MCP execution failed' } }));
    expect(runtime.converse.mock.calls[0][0]).toMatchObject({ profileId: 'research', skillKeys: ['evidence-research'] });
  });

  const projectService = () => ({
    assertTaskAccess: vi.fn(async () => ({ status: 'ready', conversationId: null })),
    getTask: vi.fn(async () => ({ status: 'ready', conversationId: null })),
    startExecution: vi.fn(async (_tenantId?: string, _userId?: string, _taskId?: string, _conversationId?: string, agentRunId = 'agent-run-1') => ({ taskId: 'task-1', tenantId: options.tenantId, userId: options.userId, runToken: 'run-1', agentRunId, context: '\n<workstation_task_data>{"facts":"Verified project facts"}</workstation_task_data>\n', routingHint: 'listing-copy\nWrite a listing', attachments: [] })),
    finishExecution: vi.fn(async () => {}),
    attachGeneratedAssets: vi.fn(async () => {}),
  });

  it('releases a lease acquired after cancellation without claiming the project task', async () => {
    const projects = projectService();
    const acquire = runLease.acquire.getMockImplementation();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    runLease.acquire.mockImplementationOnce(async (scope: any) => { await gate; return acquire(scope); });
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    const sub = service.converse({ ...options, taskId: 'task-1', attachments: [attachmentFor()] }).subscribe();
    await vi.waitFor(() => expect(runLease.acquire).toHaveBeenCalledOnce());
    sub.unsubscribe();
    release();
    await service.stopAndDrain();
    expect(runLease.finish).toHaveBeenCalledWith(expect.anything(), 'canceled');
    expect(projects.startExecution).not.toHaveBeenCalled();
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
    expect(runtime.converse).not.toHaveBeenCalled();
  });

  it('stores and delivers only the revised answer while retaining usage from earlier drafts', async () => {
    const projects = projectService();
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => {
      const events: AgentEvent[] = [
        successfulEvents()[0],
        { type: 'text_delta', delta: 'Unverified stock.' },
        successfulEvents()[3],
        { type: 'message_revise', reason: 'grounding' },
        { type: 'text_delta', delta: 'Confirmed availability.' },
      ];
      events.forEach(event => subscriber.next(event));
      subscriber.complete();
    }));
    await collect(service.converse({ ...options, taskId: 'task-1' }));
    expect(records.find(r => r.role === 'assistant')).toMatchObject({
      content: { text: 'Confirmed availability.' }, tokensIn: 10, tokensOut: 4,
    });
    expect(projects.finishExecution).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'review', text: 'Confirmed availability.' }));
  });

  it('passes verified project context as user data and waits for pending-review persistence before done', async () => {
    const projects = projectService();
    let finish!: () => void;
    projects.finishExecution.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    const observed: AgentEvent[] = [];
    const result = collect(service.converse({ ...options, taskId: 'task-1' }), (event) => observed.push(event));
    await vi.waitFor(() => expect(projects.finishExecution).toHaveBeenCalled());
    expect(projects.startExecution).toHaveBeenCalledWith(options.tenantId, options.userId, 'task-1', options.conversationId, 'agent-run-1');
    expect(runtime.converse.mock.calls[0][0].history.at(-1)).toMatchObject({ role: 'user', content: options.userText });
    expect(runtime.converse.mock.calls[0][0].contextEvidence).toContainEqual(expect.objectContaining({ kind: 'task', text: expect.stringContaining('Verified project facts'), routingHint: 'listing-copy\nWrite a listing' }));
    expect(runtime.converse.mock.calls[0][0].systemPrompt).toBeUndefined();
    expect(projects.finishExecution).toHaveBeenCalledWith(expect.objectContaining({ runToken: 'run-1', agentRunId: 'agent-run-1' }), { status: 'review', text: 'Verified response', sourceMessageId: expect.stringMatching(/^stored-/) });
    expect(observed.some((event) => event.type === 'done')).toBe(false);
    expect(activeRun).toMatchObject({ agentRunId: 'agent-run-1' });
    expect(runLease.finish).not.toHaveBeenCalled();
    finish();
    await result;
    expect(observed.at(-1)?.type).toBe('done');
    expect(activeRun).toBeUndefined();
    expect(projects.finishExecution).toHaveBeenCalledOnce();
  });

  it('does not start the runtime or persist user input when the task is unavailable', async () => {
    const projects = projectService();
    projects.startExecution.mockRejectedValueOnce(new Error('Task is not owned by this user'));
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    await expect(collect(service.converse({ ...options, taskId: 'task-1' }))).rejects.toThrow('not owned');
    expect(runtime.converse).not.toHaveBeenCalled();
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(prisma.asset.findMany).not.toHaveBeenCalled();
    expect(trace.openRun).not.toHaveBeenCalled();
    expect(runLease.finish).toHaveBeenCalledWith(expect.objectContaining({ agentRunId: 'agent-run-1' }), 'failed');
  });

  it('marks a failed model run as failed without creating a successful deliverable', async () => {
    const projects = projectService();
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => subscriber.error(new Error('Gateway unavailable'))));
    await collect(service.converse({ ...options, taskId: 'task-1' }));
    expect(projects.finishExecution).toHaveBeenCalledWith(expect.anything(), { status: 'failed', error: 'Gateway unavailable' });
    expect(projects.finishExecution).toHaveBeenCalledOnce();
  });

  it.each([
    ['max_steps', '达到执行步数上限'],
    ['rejected', '请求被拒绝'],
  ] as const)('does not move a task to review when a completed stream ends with %s', async (stopReason, expectedError) => {
    const projects = projectService();
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => {
      subscriber.next(successfulEvents()[0]);
      subscriber.next({ type: 'text_delta', delta: 'Incomplete draft' });
      subscriber.next({ type: 'message_complete', messageId: 'incomplete-message', stopReason });
      subscriber.next({ type: 'done', conversationId: options.conversationId });
      subscriber.complete();
    }));
    await collect(service.converse({ ...options, taskId: 'task-1' }));
    expect(projects.finishExecution).toHaveBeenCalledWith(expect.anything(), { status: 'failed', error: expect.stringContaining(expectedError) });
    expect(projects.finishExecution).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'review' }));
    expect(records.find((row) => row.role === 'assistant').content).toMatchObject({ failed: true, text: 'Incomplete draft' });
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorReason: expect.stringContaining(expectedError) }));
  });

  it('marks a stopped stream as canceled and waits for its status write before allowing another turn', async () => {
    const projects = projectService();
    let finish!: () => void;
    projects.finishExecution.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>(() => {}));
    const subscription = service.converse({ ...options, taskId: 'task-1' }).subscribe();
    await vi.waitFor(() => expect(runtime.converse).toHaveBeenCalledOnce());
    subscription.unsubscribe();
    await vi.waitFor(() => expect(projects.finishExecution).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'canceled' })));
    await expect(collect(service.converse(options))).rejects.toThrow('仍在执行');
    finish();
    await vi.waitFor(() => expect(activeRun).toBeUndefined());
    await collect(service.converse(options));
  });

  it('cancels a task claim that finishes after the client disconnects during preparation', async () => {
    const projects = projectService();
    let release!: (value: any) => void;
    const execution = await projects.startExecution();
    projects.startExecution.mockClear();
    projects.startExecution.mockImplementationOnce(() => new Promise<any>((resolve) => { release = resolve; }));
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    const subscription = service.converse({ ...options, taskId: 'task-1' }).subscribe();
    await vi.waitFor(() => expect(projects.startExecution).toHaveBeenCalledOnce());
    subscription.unsubscribe();
    release(execution);
    await vi.waitFor(() => expect(projects.finishExecution).toHaveBeenCalledWith(execution, expect.objectContaining({ status: 'canceled' })));
    expect(runtime.converse).not.toHaveBeenCalled();
  });

  it('never treats a mock or unresolved model reply as an Agent deliverable', async () => {
    const projects = projectService();
    service = new AgentService(prisma, runtime, safety, trace, runLease, projects as any);
    runtime.converse.mockImplementationOnce(() => new Observable<AgentEvent>((subscriber) => {
      subscriber.next({ type: 'text_delta', delta: 'A demonstration reply without a real model' });
      subscriber.complete();
    }));
    await collect(service.converse({ ...options, taskId: 'task-1' }));
    expect(projects.finishExecution).toHaveBeenCalledWith(expect.anything(), { status: 'failed', error: expect.stringContaining('未验证到真实模型连接') });
    expect(projects.attachGeneratedAssets).not.toHaveBeenCalled();
    expect(runLease.finish).toHaveBeenCalledWith(expect.objectContaining({ agentRunId: 'agent-run-1' }), 'failed');
    expect(trace.closeRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorReason: expect.stringContaining('未验证到真实模型连接') }));
    expect(records.find((row) => row.role === 'assistant').content).toMatchObject({ failed: true });
  });
});

describe('AgentService conversation deletion fencing', () => {
  const deletionService = (activeRunLeaseUntil: Date | null) => {
    const now = new Date('2026-11-11T00:00:00.000Z');
    const tx = {
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ activeRunId: activeRunLeaseUntil ? 'agent-run-1' : null, activeRunLeaseUntil }])
        .mockResolvedValueOnce([{ now }]),
      message: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
      conversation: { delete: vi.fn().mockResolvedValue({ id: 'conversation-1' }) },
    };
    const prisma = { $transaction: vi.fn((operation: (db: any) => Promise<unknown>) => operation(tx)) };
    const service = new AgentService(prisma as any, {} as any, {} as any, {} as any, {} as any);
    return { service, tx };
  };

  it('rejects deletion while the row-locked conversation has an active lease', async () => {
    const { service, tx } = deletionService(new Date('2026-11-11T00:01:00.000Z'));
    await expect(service.deleteConversation('tenant-1', 'user-1', 'conversation-1')).rejects.toThrow(/仍在执行/);
    expect(tx.message.deleteMany).not.toHaveBeenCalled();
    expect(tx.conversation.delete).not.toHaveBeenCalled();
  });

  it('allows deletion after the row-locked lease has expired', async () => {
    const { service, tx } = deletionService(new Date('2026-11-10T23:59:00.000Z'));
    await expect(service.deleteConversation('tenant-1', 'user-1', 'conversation-1')).resolves.toEqual({ deleted: true });
    expect(tx.message.deleteMany).toHaveBeenCalledWith({ where: { conversationId: 'conversation-1' } });
    expect(tx.conversation.delete).toHaveBeenCalledWith({ where: { id: 'conversation-1' } });
  });
});
