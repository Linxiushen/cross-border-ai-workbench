import { describe, expect, it, vi } from 'vitest';
import { RagService } from './rag.service';

const input = { tenantId: 'tenant-a', userId: 'user-a', docId: '41a5ae8c-e55f-49dd-96bf-302460bd880c', title: 'Source document', text: 'This is enough actual source text to index the knowledge document.', source: 'url', uri: 'https://source.example.test/document', tags: ['policy'] };

function create() {
  const docs = new Map<string, any>(); let chunks: any[] = []; let serial = 0;
  const matches = (row: any, where: any) => row && (!where.id || row.id === where.id) && (!where.docId || row.docId === where.docId) && (!where.tenantId || row.tenantId === where.tenantId) &&
    (!where.status || (typeof where.status === 'string' ? row.status === where.status : row.status !== where.status.not));
  const prisma: any = {
    knowledgeDoc: {
      findFirst: vi.fn(async ({ where }) => [...docs.values()].find((row) => matches(row, where)) ?? null),
      create: vi.fn(async ({ data }) => {
        const id = data.id ?? `random-${++serial}`;
        if (docs.has(id)) throw Object.assign(new Error('unique key'), { code: 'P2002' });
        const row = { ...data, id, chunkCount: 0 }; docs.set(id, row); return { ...row };
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0; for (const row of docs.values()) if (matches(row, where)) { Object.assign(row, data); count++; }
        return { count };
      }),
      update: vi.fn(async ({ where, data }) => { const row = docs.get(where.id); if (!row) throw new Error('not found'); Object.assign(row, data); return { ...row }; }),
    },
    knowledgeChunk: {
      createMany: vi.fn(async ({ data }) => { chunks.push(...data); return { count: data.length }; }),
      deleteMany: vi.fn(async ({ where }) => { const before = chunks.length; chunks = chunks.filter((row) => !matches(row, where)); return { count: before - chunks.length }; }),
    },
  };
  let queue = Promise.resolve();
  prisma.$transaction = vi.fn((operation: any) => {
    const transaction = queue.then(async () => {
      const previousDocs = structuredClone([...docs]); const previousChunks = structuredClone(chunks);
      try { return await operation(prisma); }
      catch (error) { docs.clear(); for (const [id, row] of previousDocs) docs.set(id, row); chunks = previousChunks; throw error; }
    });
    queue = transaction.then(() => {}, () => {}); return transaction;
  });
  const embedding = { dimensions: 2, embedBatch: vi.fn(async (texts: string[]) => texts.map(() => [0.8, 0.6])) };
  return { service: new RagService(prisma, embedding as any), prisma, embedding, docs, chunks: () => chunks };
}

describe('knowledge ingestion atomicity and idempotency', () => {
  it('reuses an already-ready document for the same tenant and stable job ID without embedding again', async () => {
    const { service, prisma, embedding, chunks } = create();
    expect(await service.ingest(input)).toEqual({ docId: input.docId, chunkCount: 1 });
    expect(await service.ingest(input)).toEqual({ docId: input.docId, chunkCount: 1 });
    expect(prisma.knowledgeDoc.create).toHaveBeenCalledOnce();
    expect(embedding.embedBatch).toHaveBeenCalledOnce(); expect(chunks()).toHaveLength(1);
  });

  it('does not reuse or overwrite a document belonging to another tenant or user', async () => {
    for (const owner of [{ tenantId: 'victim', userId: input.userId }, { tenantId: input.tenantId, userId: 'other-user' }]) {
      const { service, embedding, docs } = create();
      docs.set(input.docId, { ...input, ...owner, id: input.docId, status: 'ready', chunkCount: 7 });
      await expect(service.ingest(input)).rejects.toMatchObject({ status: 404 });
      expect(embedding.embedBatch).not.toHaveBeenCalled();
      expect(docs.get(input.docId)).toMatchObject({ ...owner, status: 'ready', chunkCount: 7 });
    }
  });

  it('marks embedding failures as failed and retries under the same document ID without duplicate chunks', async () => {
    const { service, embedding, docs, chunks } = create();
    embedding.embedBatch.mockRejectedValueOnce(new Error('embedding unavailable'));
    await expect(service.ingest(input)).rejects.toThrow('embedding unavailable');
    expect(docs.get(input.docId)).toMatchObject({ status: 'failed', chunkCount: 0 });
    expect(chunks()).toHaveLength(0);
    await service.ingest(input);
    expect(docs.size).toBe(1); expect(chunks()).toHaveLength(1);
    expect(docs.get(input.docId)).toMatchObject({ status: 'ready', chunkCount: 1 });
  });

  it('rolls back new chunks when marking a document ready fails', async () => {
    const { service, prisma, docs, chunks } = create();
    const update = prisma.knowledgeDoc.updateMany.getMockImplementation();
    prisma.knowledgeDoc.updateMany.mockImplementation(async (query: any) => { if (query.data.status === 'ready') throw new Error('ready write failed'); return update(query); });
    await expect(service.ingest(input)).rejects.toThrow('ready write failed');
    expect(chunks()).toHaveLength(0);
    expect(docs.get(input.docId)).toMatchObject({ status: 'failed' });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it('replaces leftovers in a pending document atomically instead of duplicating them', async () => {
    const { service, docs, prisma, chunks } = create();
    docs.set(input.docId, { ...input, id: input.docId, status: 'pending', chunkCount: 0 });
    await prisma.knowledgeChunk.createMany({ data: [{ tenantId: input.tenantId, docId: input.docId, ordinal: 0, text: 'partial old chunk' }] });
    await service.ingest(input);
    expect(chunks()).toHaveLength(1); expect(chunks()[0].text).toBe(input.text);
    expect(prisma.knowledgeDoc.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: input.docId, tenantId: input.tenantId, status: { not: 'ready' } }, data: { status: 'pending' } }));
  });

  it('serializes concurrent finalization so retries cannot insert the same chunks twice', async () => {
    const { service, docs, chunks } = create();
    const results = await Promise.all([service.ingest(input), service.ingest(input)]);
    expect(results).toEqual([{ docId: input.docId, chunkCount: 1 }, { docId: input.docId, chunkCount: 1 }]);
    expect(docs.size).toBe(1); expect(chunks()).toHaveLength(1);
  });

  it('stops before any mutation when already canceled', async () => {
    const { service, prisma } = create(); const ctrl = new AbortController(); ctrl.abort(new Error('canceled'));
    await expect(service.ingest({ ...input, signal: ctrl.signal } as any)).rejects.toThrow('canceled');
    expect(prisma.knowledgeDoc.create).not.toHaveBeenCalled(); expect(prisma.knowledgeDoc.updateMany).not.toHaveBeenCalled();
  });

  it('forwards cancellation and never commits chunks when embedding resolves after cancellation', async () => {
    const { service, embedding, docs, chunks } = create(); const ctrl = new AbortController();
    let release!: () => void;
    embedding.embedBatch.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([[1, 0]]); }));
    const pending = service.ingest({ ...input, signal: ctrl.signal } as any); const rejected = expect(pending).rejects.toThrow('canceled');
    await vi.waitFor(() => expect(embedding.embedBatch).toHaveBeenCalledOnce());
    expect(embedding.embedBatch).toHaveBeenCalledWith([input.text], ctrl.signal);
    ctrl.abort(new Error('canceled')); await rejected; release(); await Promise.resolve();
    expect(chunks()).toHaveLength(0); expect(docs.get(input.docId)).toMatchObject({ status: 'failed' });
  });

  it.each([{ vectors: [] }, { vectors: [[NaN, 0]] }, { vectors: [[1]] }, { vectors: [[0, 0, 0]] }, { vectors: [[0, 0]] }])('rejects missing, non-finite or incompatible vectors before publishing ready', async ({ vectors }) => {
    const { service, embedding, docs, chunks } = create(); embedding.embedBatch.mockResolvedValueOnce(vectors);
    await expect(service.ingest(input)).rejects.toThrow(/embedding/i);
    expect(chunks()).toHaveLength(0); expect(docs.get(input.docId)).toMatchObject({ status: 'failed' });
  });

  it('does not resurrect a document deleted while embedding was pending', async () => {
    const { service, embedding, docs, chunks } = create();
    let release!: () => void;
    embedding.embedBatch.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([[1, 0]]); }));
    const pending = service.ingest(input); const rejected = expect(pending).rejects.toMatchObject({ status: 404 });
    await vi.waitFor(() => expect(embedding.embedBatch).toHaveBeenCalledOnce());
    docs.delete(input.docId); release(); await rejected;
    expect(docs.size).toBe(0); expect(chunks()).toHaveLength(0);
  });

  it.each([' '.repeat(100), 'a'.repeat(80_001)])('rejects empty or truncated source text before writing a document', async (text) => {
    const { service, prisma, embedding } = create();
    await expect(service.ingest({ ...input, text })).rejects.toMatchObject({ status: 400 });
    expect(prisma.knowledgeDoc.create).not.toHaveBeenCalled(); expect(embedding.embedBatch).not.toHaveBeenCalled();
  });

  it('rejects reusing a job ID for a different source without overwriting the completed index', async () => {
    const { service, docs, embedding } = create(); await service.ingest(input);
    await expect(service.ingest({ ...input, uri: 'https://different.example.test' })).rejects.toMatchObject({ status: 409 });
    expect(docs.get(input.docId)).toMatchObject({ uri: input.uri, status: 'ready' });
    expect(embedding.embedBatch).toHaveBeenCalledOnce();
  });

  it.each([{ tags: Array(33).fill('tag') }, { tags: ['x'.repeat(65)] }, { tags: [' '] }])('rejects invalid indexing metadata before creating a document', async ({ tags }) => {
    const { service, prisma } = create();
    await expect(service.ingest({ ...input, tags })).rejects.toMatchObject({ status: 400 });
    expect(prisma.knowledgeDoc.create).not.toHaveBeenCalled();
  });

  it('finishes a pending document creation after cancellation and marks the row failed without embedding', async () => {
    const { service, prisma, embedding, docs } = create(); const ctrl = new AbortController();
    const originalCreate = prisma.knowledgeDoc.create.getMockImplementation(); let release!: () => void;
    prisma.knowledgeDoc.create.mockImplementationOnce((query: any) => new Promise((resolve) => { release = () => resolve(originalCreate(query)); }));
    const pending = service.ingest({ ...input, signal: ctrl.signal }); const rejected = expect(pending).rejects.toThrow('canceled during create');
    await vi.waitFor(() => expect(prisma.knowledgeDoc.create).toHaveBeenCalledOnce());
    ctrl.abort(new Error('canceled during create')); release(); await rejected;
    expect(docs.get(input.docId)).toMatchObject({ status: 'failed', chunkCount: 0 });
    expect(embedding.embedBatch).not.toHaveBeenCalled();
  });

  it('rolls back chunk insertion when cancellation happens before ready publication', async () => {
    const { service, prisma, docs, chunks } = create(); const ctrl = new AbortController();
    const insert = prisma.knowledgeChunk.createMany.getMockImplementation();
    prisma.knowledgeChunk.createMany.mockImplementationOnce(async (query: any) => { const result = await insert(query); ctrl.abort(new Error('canceled before ready')); return result; });
    await expect(service.ingest({ ...input, signal: ctrl.signal })).rejects.toThrow('canceled before ready');
    expect(chunks()).toHaveLength(0); expect(docs.get(input.docId)).toMatchObject({ status: 'failed' });
  });
});
