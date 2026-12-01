import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageJobBilling } from './image-job-billing';
import { ImageGenerationTool } from './image-generation.tool';
import { ImageEditTool, VideoGenerateTool, VisionAnalyzeTool } from './qwen-media.tool';

const context = () => ({ tenantId: 'tenant', userId: 'user', emit: vi.fn() });
const fixture = (delta: number | null = -25) => ({ prisma: { creditLedgerEntry: { aggregate: vi.fn().mockResolvedValue({ _count: { id: delta === null ? 0 : 1 }, _sum: { delta } }) } }, billing: { getBalance: vi.fn().mockResolvedValue(75) } });

describe('media tools report actual durable credits', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it('reads only this tenant/job consume ledger sum and displays the estimate separately', async () => {
    const { prisma, billing } = fixture(-25);
    const ctx = context();
    const result = await imageJobBilling(prisma as any, billing as any, ctx, 'job', 50);
    expect(prisma.creditLedgerEntry.aggregate).toHaveBeenCalledExactlyOnceWith({ where: { tenantId: 'tenant', refType: 'image_job', refId: 'job', reason: 'consume' }, _sum: { delta: true }, _count: { id: true } });
    expect(result).toEqual({ creditsCharged: 25, output: { estimated_credits: 50, credits_charged: 25, billing_status: 'settled' } });
    expect(ctx.emit).toHaveBeenCalledExactlyOnceWith({ type: 'credit_used', amount: 25, balance: 75 });
  });

  it('never turns a missing or unavailable ledger into a successful charge receipt', async () => {
    for (const unavailable of [false, true]) {
      const { prisma, billing } = fixture(null);
      if (unavailable) prisma.creditLedgerEntry.aggregate.mockRejectedValueOnce(new Error('Database unavailable'));
      const ctx = context();
      const result = await imageJobBilling(prisma as any, billing as any, ctx, 'job', 50);
      expect(result).toMatchObject({ creditsCharged: undefined, output: { estimated_credits: 50, credits_charged: null, billing_status: 'pending_reconciliation' } });
      expect(ctx.emit).not.toHaveBeenCalled();
    }
  });

  it.each(['image', 'video', 'edit'])('the %s tool uses the actual settlement helper', async (kind) => {
    const { prisma, billing } = fixture(-10);
    const database = { ...prisma, imageJob: { findUnique: vi.fn().mockResolvedValue({ id: 'job', status: 'done', outputAssetIds: ['asset'] }) }, asset: { findUnique: vi.fn().mockResolvedValue({ tenantId: 'tenant', cdnUrl: 'https://own.example/source.png' }), findMany: vi.fn().mockResolvedValue([{ id: 'asset', mimeType: 'image/png', cdnUrl: 'https://own.example/output.png' }]) } };
    const image = { createJob: vi.fn().mockResolvedValue({ jobId: 'job', estimatedCredits: 20 }) };
    const ctx = context();
    const tool = kind === 'image' ? new ImageGenerationTool(image as any, billing as any, database as any) : kind === 'video' ? new VideoGenerateTool(image as any, billing as any, database as any) : new ImageEditTool(image as any, billing as any, database as any);
    const result = await tool.execute({ feature_code: 'v03_compose_scene', source_asset_id: 'asset', edit_type: 'scene_variant', prompt: 'Use verified source' }, ctx);
    expect(result.creditsCharged).toBe(10);
    expect(result.output).toMatchObject({ estimated_credits: 20, credits_charged: 10, billing_status: 'settled' });
    expect(ctx.emit).toHaveBeenCalledWith({ type: 'credit_used', amount: 10, balance: 75 });
  });

  it.each([true, false])('vision emits a receipt only when chargeUsage succeeds (%s)', async (succeeds) => {
    vi.stubEnv('DASHSCOPE_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ output: { text: 'Verified image analysis' } }), { headers: { 'content-type': 'application/json' } })));
    const billing = { chargeUsage: succeeds ? vi.fn().mockResolvedValue({ balanceAfter: 95 }) : vi.fn().mockRejectedValue(new Error('Billing unavailable')) };
    const ctx = context();
    const result = await new VisionAnalyzeTool({} as any, billing as any).execute({ prompt: 'Describe', image_url: 'https://own.example/input.png' }, ctx);
    expect(billing.chargeUsage).toHaveBeenCalledWith(expect.objectContaining({ refId: expect.stringMatching(/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i) }));
    if (succeeds) {
      expect(result.creditsCharged).toBe(5);
      expect(ctx.emit).toHaveBeenCalledWith({ type: 'credit_used', amount: 5, balance: 95 });
    } else {
      expect(result.creditsCharged).toBeUndefined();
      expect(result.output.billing_status).toBe('pending_reconciliation');
      expect(ctx.emit).not.toHaveBeenCalled();
    }
  });
});
