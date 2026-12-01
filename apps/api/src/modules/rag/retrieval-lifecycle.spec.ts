import { describe, expect, it, vi } from 'vitest';
import { KnowledgeSearchTool } from '../../mcp/tools/knowledge-search.tool';
import { RagService } from './rag.service';
import { HydeRerankService } from './hyde-rerank.service';
import { CragService } from './crag.service';
import { RetrievalRouterService } from './retrieval-router.service';
import { MultiQueryService } from './multi-query.service';
import { ToolCacheService } from '../../mcp/tool-cache.service';

const row = (chunkId = 'one', score = 0.8) => ({ chunkId, docId: 'doc', docTitle: 'Doc', text: 'real document passage', ordinal: 0, score, tags: [] });
const execution = (signal = new AbortController().signal) => ({ tenantId: 'tenant-a', userId: 'user-a', connectionId: 'selected-connection', modelId: 'selected-model', signal });
const stubRag = () => ({ hasIndexedContent: vi.fn().mockResolvedValue(true), retrieve: vi.fn().mockResolvedValue([row()]) });
const legacyClient = () => ({ messages: { create: vi.fn().mockResolvedValue({ content: [], usage: {} }) } });

describe('KnowledgeSearchTool inherited execution', () => {
  it.each(['', '   ', 'q'.repeat(4001)])('rejects an empty or oversized question before checking the index or calling a model', async (query) => {
    const rag = stubRag(); const hyde = { retrieveHydeRerank: vi.fn() };
    await expect(new KnowledgeSearchTool(rag as any, hyde as any).execute({ query }, { tenantId: 'tenant-a', userId: 'user-a' })).rejects.toMatchObject({ status: 400 });
    expect(rag.hasIndexedContent).not.toHaveBeenCalled(); expect(hyde.retrieveHydeRerank).not.toHaveBeenCalled();
  });

  it.each([{ tags: Array(33).fill('tag') }, { tags: ['x'.repeat(65)] }, { tags: ['   '] }])('rejects an invalid tag filter before database work', async ({ tags }) => {
    const rag = stubRag();
    await expect(new KnowledgeSearchTool(rag as any).execute({ query: 'valid', tags }, { tenantId: 'tenant-a', userId: 'user-a' })).rejects.toMatchObject({ status: 400 });
    expect(rag.hasIndexedContent).not.toHaveBeenCalled();
  });

  it.each(['cosine', 'hyde', 'corrective', 'auto', 'multi_query'])('passes selected model and cancellation into %s retrieval', async (mode) => {
    const context = execution();
    const rag = stubRag();
    const hyde = { retrieveHydeRerank: vi.fn().mockResolvedValue({ results: [row()], hydeUsed: false, rerankUsed: false }) };
    const crag = { retrieve: vi.fn().mockResolvedValue({ results: [row()], confidence: 'high', corrective: false }) };
    const router = { retrieveAdaptive: vi.fn().mockResolvedValue({ results: [row()], strategy: 'naive', classifiedAs: 'naive', gated: false }) };
    const multi = { retrieveMultiQuery: vi.fn().mockResolvedValue({ results: [row()], method: 'rrf', queriesUsed: ['brand'] }) };
    const tool = new KnowledgeSearchTool(rag as any, mode === 'cosine' ? undefined : hyde as any, crag as any, router as any, multi as any);
    await tool.execute({ query: 'brand', ...(mode === 'corrective' ? { corrective: true } : mode === 'auto' ? { auto: true } : mode === 'multi_query' ? { multi_query: true } : {}) }, {
      tenantId: context.tenantId, userId: context.userId, modelConnectionId: context.connectionId, modelId: context.modelId, signal: context.signal,
    });
    const called = mode === 'cosine' ? rag.retrieve : mode === 'hyde' ? hyde.retrieveHydeRerank : mode === 'corrective' ? crag.retrieve : mode === 'auto' ? router.retrieveAdaptive : multi.retrieveMultiQuery;
    expect(called).toHaveBeenCalledWith(expect.objectContaining(context));
  });

  it('does not query anything after cancellation', async () => {
    const rag = stubRag();
    const controller = new AbortController();
    controller.abort(new Error('search canceled'));
    await expect(new KnowledgeSearchTool(rag as any).execute({ query: 'brand' }, { tenantId: 'tenant-a', userId: 'user-a', signal: controller.signal })).rejects.toThrow('search canceled');
    expect(rag.retrieve).not.toHaveBeenCalled();
  });

  it.each(['hyde', 'corrective', 'auto', 'multi_query'])('skips %s model work when there are no indexed chunks for the requested tags', async (mode) => {
    const rag = stubRag();
    rag.hasIndexedContent.mockResolvedValue(false);
    const called = vi.fn();
    const tool = new KnowledgeSearchTool(rag as any, { retrieveHydeRerank: called } as any, { retrieve: called } as any, { retrieveAdaptive: called } as any, { retrieveMultiQuery: called } as any);
    const ctx = { tenantId: 'tenant-a', userId: 'user-a', signal: new AbortController().signal };
    const result = await tool.execute({ query: 'brand', tags: ['empty-tag'], [mode]: true }, ctx);
    expect(result.output).toMatchObject({ count: 0, results: [], retrievalMode: 'empty_index' });
    expect(rag.hasIndexedContent).toHaveBeenCalledExactlyOnceWith('tenant-a', ['empty-tag'], ctx.signal);
    expect(called).not.toHaveBeenCalled();
    expect(rag.retrieve).not.toHaveBeenCalled();
  });

  it('reflects newly indexed and deleted documents rather than replaying an old query cache entry', async () => {
    let cached: any;
    const prisma = { toolCache: {
      findUnique: vi.fn(async () => cached),
      upsert: vi.fn(async ({ create }: any) => { cached = { id: 'cache', ...create }; }),
      update: vi.fn().mockResolvedValue({}),
    } };
    const cache = new ToolCacheService(prisma as any);
    const rag = stubRag();
    const tool = new KnowledgeSearchTool(rag as any);
    const input = { query: 'brand' };
    const run = () => cache.runWithCache(tool, 'tenant-a', input, () => tool.execute(input, { tenantId: 'tenant-a', userId: 'user-a' }));
    rag.retrieve.mockResolvedValue([]);
    expect((await run()).output.count).toBe(0);
    rag.retrieve.mockResolvedValue([row()]);
    expect((await run()).output.count).toBe(1);
    rag.retrieve.mockResolvedValue([]);
    expect((await run()).output.count).toBe(0);
  });
});

describe('RAG model routing and cancellation boundaries', () => {
  it('only checks and retrieves ready documents in the same tenant and requested tags', async () => {
    const data = [
      { id: 'ready-own', tenantId: 'tenant-a', embedding: [1], docId: 'own', text: 'OWN READY', ordinal: 0, doc: { tenantId: 'tenant-a', status: 'ready', title: 'Own', tags: ['policy'] } },
      { id: 'pending-own', tenantId: 'tenant-a', embedding: [1], docId: 'pending', text: 'PENDING CONTENT', ordinal: 0, doc: { tenantId: 'tenant-a', status: 'pending', title: 'Pending', tags: ['policy'] } },
      { id: 'failed-own', tenantId: 'tenant-a', embedding: [1], docId: 'failed', text: 'FAILED CONTENT', ordinal: 0, doc: { tenantId: 'tenant-a', status: 'failed', title: 'Failed', tags: ['policy'] } },
      { id: 'other-tenant', tenantId: 'tenant-b', embedding: [1], docId: 'other', text: 'OTHER TENANT', ordinal: 0, doc: { tenantId: 'tenant-b', status: 'ready', title: 'Other', tags: ['policy'] } },
      { id: 'wrong-parent', tenantId: 'tenant-a', embedding: [1], docId: 'foreign', text: 'FOREIGN PARENT', ordinal: 0, doc: { tenantId: 'tenant-b', status: 'ready', title: 'Foreign', tags: ['policy'] } },
      { id: 'wrong-tags', tenantId: 'tenant-a', embedding: [1], docId: 'market', text: 'DIFFERENT TAGS', ordinal: 0, doc: { tenantId: 'tenant-a', status: 'ready', title: 'Market', tags: ['market'] } },
    ];
    const filter = (where: any) => data.filter((chunk) => chunk.tenantId === where.tenantId &&
      (!where.doc?.tenantId || chunk.doc.tenantId === where.doc.tenantId) &&
      (!where.doc?.status || chunk.doc.status === where.doc.status) &&
      (!where.doc?.tags || chunk.doc.tags.some((tag) => where.doc.tags.hasSome.includes(tag))));
    const prisma = { knowledgeChunk: {
      findFirst: vi.fn(async ({ where }: any) => filter(where)[0] ?? null),
      findMany: vi.fn(async ({ where }: any) => filter(where)),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    } };
    const embedding = { embed: vi.fn().mockResolvedValue([1]), cosineSimilarity: vi.fn().mockReturnValue(1) };
    const rag = new RagService(prisma as any, embedding as any);
    expect(await rag.hasIndexedContent('tenant-a', ['policy'])).toBe(true);
    expect(await rag.hasIndexedContent('tenant-a', ['absent'])).toBe(false);
    expect((await rag.retrieve({ tenantId: 'tenant-a', query: 'policy', tags: ['policy'] })).map((result) => result.text)).toEqual(['OWN READY']);
    expect(prisma.knowledgeChunk.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: ['ready-own'] } }, data: { totalRetrievals: { increment: 1 } } });
  });

  it('does not read candidates when canceled during query embedding', async () => {
    const ctrl = new AbortController();
    let release!: (value: number[]) => void;
    const embed = { embed: vi.fn(() => new Promise<number[]>((resolve) => { release = resolve; })) };
    const prisma = { knowledgeChunk: { findMany: vi.fn().mockResolvedValue([]) } };
    const service = new RagService(prisma as any, embed as any);
    const pending = service.retrieve({ tenantId: 'tenant-a', query: 'brand', signal: ctrl.signal } as any);
    const rejected = expect(pending).rejects.toThrow('embedding canceled');
    await vi.waitFor(() => expect(embed.embed).toHaveBeenCalledOnce());
    ctrl.abort(new Error('embedding canceled'));
    release([1]);
    await rejected;
    expect(prisma.knowledgeChunk.findMany).not.toHaveBeenCalled();
  });

  it('uses the selected gateway for both HyDE generation and reranking', async () => {
    const context = execution();
    const rag = { retrieve: vi.fn().mockResolvedValue([row('one'), row('two', 0.5)]) };
    const structured = { completeZod: vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { passage: 'A sufficiently detailed hypothetical passage about the requested brand.' } })
      .mockResolvedValueOnce({ ok: true, data: { scores: [2, 9] } }) };
    const service = new (HydeRerankService as any)(rag, undefined, structured);
    const legacy = legacyClient();
    service.client = legacy;
    const result = await service.retrieveHydeRerank({ ...context, query: 'brand', topK: 1 });
    expect(result).toMatchObject({ hydeUsed: true, rerankUsed: true, results: [expect.objectContaining({ chunkId: 'two' })] });
    expect(structured.completeZod).toHaveBeenCalledTimes(2);
    for (const [call] of structured.completeZod.mock.calls) expect(call).toMatchObject(context);
    expect(rag.retrieve).toHaveBeenCalledWith(expect.objectContaining(context));
    expect(legacy.messages.create).not.toHaveBeenCalled();
  });

  it('does not fall back to global credentials after explicit-gateway HyDE failure', async () => {
    const structured = { completeZod: vi.fn().mockResolvedValue({ ok: false, error: 'selected gateway unavailable' }) };
    const service = new (HydeRerankService as any)(stubRag(), undefined, structured);
    const legacy = legacyClient();
    service.client = legacy;
    expect(await service.retrieveHydeRerank({ ...execution(), query: 'brand' })).toMatchObject({ hydeUsed: false, rerankUsed: false });
    expect(legacy.messages.create).not.toHaveBeenCalled();
  });

  it('does not swallow cancellation as a HyDE fallback', async () => {
    const ctrl = new AbortController();
    const rag = stubRag();
    const structured = { completeZod: vi.fn().mockImplementation(async () => {
      ctrl.abort(new Error('hyde canceled'));
      throw ctrl.signal.reason;
    }) };
    const service = new (HydeRerankService as any)(rag, undefined, structured);
    service.client = legacyClient();
    await expect(service.retrieveHydeRerank({ ...execution(ctrl.signal), query: 'brand' })).rejects.toThrow('hyde canceled');
    expect(rag.retrieve).not.toHaveBeenCalled();
  });

  it('forwards cancellation to legacy HyDE SDK and settles even when the provider ignores it', async () => {
    const rag = stubRag();
    const service = new HydeRerankService(rag as any);
    const create = vi.fn().mockImplementation(() => new Promise(() => {}));
    (service as any).client = { messages: { create } };
    const ctrl = new AbortController();
    const pending = service.retrieveHydeRerank({ tenantId: 'tenant-a', query: 'brand', signal: ctrl.signal });
    const rejected = expect(pending).rejects.toThrow('legacy canceled');
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    ctrl.abort(new Error('legacy canceled'));
    await rejected;
    expect(create.mock.calls[0][1]).toEqual({ signal: ctrl.signal });
    expect(rag.retrieve).not.toHaveBeenCalled();
  });

  it('preserves legacy HyDE and reranking without an explicit tenant connection', async () => {
    const rag = { retrieve: vi.fn().mockResolvedValue([row('one'), row('two')]) };
    const service = new HydeRerankService(rag as any);
    const create = vi.fn()
      .mockResolvedValueOnce({ content: [{ type: 'text', text: 'A sufficiently detailed hypothetical passage for the requested question.' }], usage: {} })
      .mockResolvedValueOnce({ content: [{ type: 'text', text: '{"scores":[1,8]}' }], usage: {} });
    (service as any).client = { messages: { create } };
    expect(await service.retrieveHydeRerank({ tenantId: 'tenant-a', query: 'brand', topK: 1 })).toMatchObject({ hydeUsed: true, rerankUsed: true, results: [{ chunkId: 'two' }] });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it.each(['hyde', 'crag', 'router', 'multi'])('rejects an explicit connection without a structured gateway in %s', async (mode) => {
    const rag = stubRag();
    const hyde = { retrieveHydeRerank: vi.fn() };
    const service = mode === 'hyde' ? new HydeRerankService(rag as any)
      : mode === 'crag' ? new CragService(rag as any, hyde as any)
      : mode === 'router' ? new RetrievalRouterService(undefined, rag as any)
      : new MultiQueryService(rag as any);
    const legacy = legacyClient();
    (service as any).client = legacy;
    const input = { ...execution(), query: 'brand' };
    const pending = mode === 'hyde' ? (service as HydeRerankService).retrieveHydeRerank(input)
      : mode === 'crag' ? (service as CragService).retrieve(input)
      : mode === 'router' ? (service as RetrievalRouterService).retrieveAdaptive(input)
      : (service as MultiQueryService).retrieveMultiQuery(input);
    await expect(pending).rejects.toThrow(/结构化检索服务不可用/);
    expect(legacy.messages.create).not.toHaveBeenCalled();
    expect(rag.retrieve).not.toHaveBeenCalled();
    expect(hyde.retrieveHydeRerank).not.toHaveBeenCalled();
  });

  it.each([{ connectionId: '' }, { connectionId: undefined, modelId: 'orphaned-model' }])('never falls back to legacy credentials for an invalid explicit selection: %s', async (selection) => {
    const rag = stubRag();
    const structured = { completeZod: vi.fn() };
    const service = new HydeRerankService(rag as any, undefined, structured as any);
    const legacy = legacyClient();
    (service as any).client = legacy;
    await expect(service.retrieveHydeRerank({ ...execution(), ...selection, query: 'brand' })).rejects.toThrow(/模型|连接/);
    expect(legacy.messages.create).not.toHaveBeenCalled();
    expect(rag.retrieve).not.toHaveBeenCalled();
  });

  it('carries the selected gateway through CRAG initial retrieve, judging and query rewrites', async () => {
    const context = execution();
    const rag = stubRag();
    const hyde = { retrieveHydeRerank: vi.fn().mockResolvedValue({ results: [row()], hydeUsed: true, rerankUsed: true }) };
    const structured = { completeZod: vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { verdict: 'weak' } })
      .mockResolvedValueOnce({ ok: true, data: { queries: ['brand alternative'] } })
      .mockResolvedValueOnce({ ok: true, data: { verdict: 'ok' } }) };
    const service = new CragService(rag as any, hyde as any, undefined, structured as any);
    const legacy = legacyClient();
    (service as any).client = legacy;
    expect(await service.retrieve({ ...context, query: 'brand' } as any)).toMatchObject({ corrective: true, confidence: 'high' });
    expect(hyde.retrieveHydeRerank).toHaveBeenCalledWith(expect.objectContaining(context));
    expect(rag.retrieve).toHaveBeenCalledWith(expect.objectContaining(context));
    expect(structured.completeZod).toHaveBeenCalledTimes(3);
    for (const [call] of structured.completeZod.mock.calls) expect(call).toMatchObject(context);
    expect(legacy.messages.create).not.toHaveBeenCalled();
  });

  it('does not use legacy CRAG rewriting when the explicit gateway returns a failure', async () => {
    const hyde = { retrieveHydeRerank: vi.fn().mockResolvedValue({ results: [row('weak', 0.2)] }) };
    const structured = { completeZod: vi.fn().mockResolvedValue({ ok: false, error: 'unavailable' }) };
    const service = new CragService(stubRag() as any, hyde as any, undefined, structured as any);
    const legacy = legacyClient();
    (service as any).client = legacy;
    await service.retrieve({ ...execution(), query: 'brand' } as any);
    expect(legacy.messages.create).not.toHaveBeenCalled();
  });

  it('does not swallow CRAG cancellation or retrieve rewritten queries afterward', async () => {
    const ctrl = new AbortController();
    const rag = stubRag();
    const hyde = { retrieveHydeRerank: vi.fn().mockResolvedValue({ results: [row('weak', 0.2)] }) };
    const structured = { completeZod: vi.fn().mockImplementation(async () => {
      ctrl.abort(new Error('rewrite canceled'));
      throw ctrl.signal.reason;
    }) };
    const service = new CragService(rag as any, hyde as any, undefined, structured as any);
    (service as any).client = legacyClient();
    await expect(service.retrieve({ ...execution(ctrl.signal), query: 'brand' } as any)).rejects.toThrow('rewrite canceled');
    expect(rag.retrieve).not.toHaveBeenCalled();
  });

  it('passes inherited context through adaptive classification and chosen retrieval', async () => {
    const context = execution();
    const structured = { completeZod: vi.fn().mockResolvedValue({ ok: true, data: { strategy: 'naive', reason: 'specific question' } }) };
    const rag = stubRag();
    const service = new RetrievalRouterService(structured as any, rag as any);
    await service.retrieveAdaptive({ ...context, query: 'What is the exact return policy for this product?' } as any);
    expect(structured.completeZod).toHaveBeenCalledWith(expect.objectContaining(context));
    expect(rag.retrieve).toHaveBeenCalledWith(expect.objectContaining(context));
  });

  it('passes inherited context to multi-query expansion and each parallel retrieval', async () => {
    const context = execution();
    const structured = { completeZod: vi.fn().mockResolvedValue({ ok: true, data: { queries: ['brand one', 'brand two'] } }) };
    const rag = stubRag();
    const service = new MultiQueryService(rag as any, structured as any);
    await service.retrieveMultiQuery({ ...context, query: 'brand' } as any);
    expect(structured.completeZod).toHaveBeenCalledWith(expect.objectContaining(context));
    expect(rag.retrieve).toHaveBeenCalledTimes(3);
    for (const [call] of rag.retrieve.mock.calls) expect(call).toMatchObject(context);
  });

  it('does not turn aborted parallel retrievals into an empty successful multi-query result', async () => {
    const ctrl = new AbortController();
    const structured = { completeZod: vi.fn().mockResolvedValue({ ok: true, data: { queries: ['brand one'] } }) };
    const rag = { retrieve: vi.fn().mockImplementation(async () => { ctrl.abort(new Error('fanout canceled')); throw ctrl.signal.reason; }) };
    const service = new MultiQueryService(rag as any, structured as any);
    await expect(service.retrieveMultiQuery({ ...execution(ctrl.signal), query: 'brand' } as any)).rejects.toThrow('fanout canceled');
  });

  it('cancels adaptive flag evaluation before starting a new retrieval', async () => {
    const ctrl = new AbortController();
    const structured = { completeZod: vi.fn().mockResolvedValue({ ok: true, data: { strategy: 'none', reason: 'skip' } }) };
    const flags = { evaluate: vi.fn().mockImplementation(() => new Promise(() => {})) };
    const rag = stubRag();
    const service = new RetrievalRouterService(structured as any, rag as any, undefined, undefined, flags as any);
    const pending = service.retrieveAdaptive({ ...execution(ctrl.signal), query: 'What does this specific policy explain?' });
    const rejected = expect(pending).rejects.toThrow('flags canceled');
    await vi.waitFor(() => expect(flags.evaluate).toHaveBeenCalledOnce());
    ctrl.abort(new Error('flags canceled'));
    await rejected;
    expect(rag.retrieve).not.toHaveBeenCalled();
  });
});
