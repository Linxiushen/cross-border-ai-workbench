import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SeedPricingRuntime } from './seed-pricing.runtime';

/**
 * Unit test: 启动自愈幂等性 + canonical 列表完整性.
 *
 * 不连真实 DB —— 用一个 in-memory Prisma stub 替代 pricingRule + creditLedgerEntry,
 * 核心断言：
 *   1. upsert 调用 24 次（与 canonical 数组长度一致）
 *   2. 重复运行不会写 credit_ledger（self-seed 只触碰 pricing_rules）
 *   3. canonical 列表里 agent_call_qwen=3 / output=10 / haiku=1 与 1 credit=¥0.001 对齐
 *   4. PRICING_RUNTIME_SEED=off 时跳过
 */

interface PricingRow {
  featureCode: string;
  unitCost: number;
  unit: string;
  description: string | null;
}

function makeFakePrisma() {
  const pricingRows: PricingRow[] = [];
  const ledgerRows: Array<Record<string, unknown>> = [];
  const upsertCalls: Array<{ where: any; create: any; update: any }> = [];
  const pricingRule = {
    upsert: vi.fn(async ({ where, create, update }: any) => {
      upsertCalls.push({ where, create, update });
      const existing = pricingRows.find((r) => r.featureCode === where.featureCode);
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      const row: PricingRow = {
        featureCode: create.featureCode,
        unitCost: create.unitCost,
        unit: create.unit,
        description: create.description ?? null,
      };
      pricingRows.push(row);
      return row;
    }),
  };
  const creditLedgerEntry = {
    create: vi.fn(async ({ data }: any) => {
      ledgerRows.push(data);
      return { id: BigInt(ledgerRows.length), ...data };
    }),
  };
  return {
    pricingRule,
    creditLedgerEntry,
    _pricingRows: pricingRows,
    _ledgerRows: ledgerRows,
    _upsertCalls: upsertCalls,
  };
}

describe('SeedPricingRuntime', () => {
  let prisma: ReturnType<typeof makeFakePrisma>;
  let svc: SeedPricingRuntime;
  const originalEnv = process.env.PRICING_RUNTIME_SEED;

  beforeEach(() => {
    prisma = makeFakePrisma();
    svc = new SeedPricingRuntime(prisma as any);
    delete process.env.PRICING_RUNTIME_SEED;
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.PRICING_RUNTIME_SEED;
    else process.env.PRICING_RUNTIME_SEED = originalEnv;
  });

  it('canonical list contains 24 rules (22 legacy + 2 new Qwen tiers)', () => {
    expect(SeedPricingRuntime.CANONICAL_RULES.length).toBe(24);
    const codes = SeedPricingRuntime.CANONICAL_RULES.map((r) => r.featureCode);
    expect(new Set(codes).size).toBe(codes.length); // unique featureCodes
    expect(codes).toContain('agent_call_qwen');
    expect(codes).toContain('agent_call_qwen_output');
    expect(codes).toContain('agent_call_haiku');
  });

  it('Qwen pricing aligns with ¥0.001/credit base', () => {
    const input = SeedPricingRuntime.CANONICAL_RULES.find((r) => r.featureCode === 'agent_call_qwen')!;
    const output = SeedPricingRuntime.CANONICAL_RULES.find((r) => r.featureCode === 'agent_call_qwen_output')!;
    // 输入 Qwen-Max ¥2.4/1M ≈ ¥0.0024/1k → 取整 3 credits (≈¥0.003)
    expect(input.unitCost).toBe(3);
    expect(input.unit).toBe('per_1k_tokens_input');
    expect(input.unitCost * SeedPricingRuntime.CREDIT_TO_RMB).toBeCloseTo(0.003, 6);
    // 输出 Qwen-Max ¥9.6/1M ≈ ¥0.0096/1k → 取整 10 credits (≈¥0.01)
    expect(output.unitCost).toBe(10);
    expect(output.unit).toBe('per_1k_tokens_output');
    expect(output.unitCost * SeedPricingRuntime.CREDIT_TO_RMB).toBeCloseTo(0.01, 6);
  });

  it('syncPricingRules calls upsert exactly 24 times on cold boot', async () => {
    const { upserted } = await svc.syncPricingRules();
    expect(upserted).toBe(24);
    expect(prisma.pricingRule.upsert).toHaveBeenCalledTimes(24);
    expect(prisma._pricingRows.length).toBe(24);
  });

  it('idempotent re-run produces zero ledger writes (and zero new pricing rows)', async () => {
    await svc.syncPricingRules();
    const rowsAfterFirst = prisma._pricingRows.length;
    const ledgerAfterFirst = prisma._ledgerRows.length;

    // Re-run twice
    await svc.syncPricingRules();
    await svc.syncPricingRules();

    expect(prisma._pricingRows.length).toBe(rowsAfterFirst);
    expect(prisma._ledgerRows.length).toBe(ledgerAfterFirst);
    expect(prisma._ledgerRows.length).toBe(0); // self-seed never touches credit_ledger
    expect(prisma.creditLedgerEntry.create).not.toHaveBeenCalled();
    // upsert called 24 * 3 = 72 total
    expect(prisma.pricingRule.upsert).toHaveBeenCalledTimes(72);
  });

  it('upsert by featureCode primary key (where clause shape)', async () => {
    await svc.syncPricingRules();
    for (const call of prisma._upsertCalls) {
      expect(call.where).toHaveProperty('featureCode');
      expect(typeof call.where.featureCode).toBe('string');
      // create + update both carry unitCost (so re-deploy with changed price overwrites)
      expect(call.create).toHaveProperty('unitCost');
      expect(call.update).toHaveProperty('unitCost');
    }
  });

  it('every existing image/listing/keyword/audit unitCost matches ¥0.001 base (sanity)', () => {
    const expected: Record<string, number> = {
      v01_ai_model: 40,
      v02_mannequin: 30,
      v03_compose_white_bg: 20,
      v03_compose_scene: 25,
      v03_compose_a_plus: 30,
      v04_product_swap: 15,
      v05_model_scene_swap: 50,
      v06_flat_tryon: 30,
      v07_kids_model: 40,
      v08_inpaint: 10,
      v09_scene_variant: 15,
      v10_pattern_gen: 25,
      v11_text_to_image: 10,
      v12_video_5s: 300,
      v12_video_15s: 800,
      listing_full_gen: 50,
      competitor_review_analysis: 100,
      keyword_mining: 50,
      daily_shop_audit: 20,
      agent_call_haiku: 1,
      agent_call_sonnet: 2,
      agent_call_opus: 8,
    };
    for (const [code, cost] of Object.entries(expected)) {
      const rule = SeedPricingRuntime.CANONICAL_RULES.find((r) => r.featureCode === code);
      expect(rule, `missing rule ${code}`).toBeDefined();
      expect(rule!.unitCost, `unitCost mismatch ${code}`).toBe(cost);
    }
  });

  it('PRICING_RUNTIME_SEED=off short-circuits onApplicationBootstrap', async () => {
    process.env.PRICING_RUNTIME_SEED = 'off';
    await svc.onApplicationBootstrap();
    expect(prisma.pricingRule.upsert).not.toHaveBeenCalled();
    expect(prisma._pricingRows.length).toBe(0);
  });

  it('onApplicationBootstrap runs the sync by default', async () => {
    await svc.onApplicationBootstrap();
    expect(prisma.pricingRule.upsert).toHaveBeenCalledTimes(24);
  });
});
