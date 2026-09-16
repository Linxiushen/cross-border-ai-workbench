import { describe, it, expect } from 'vitest';
import { ModelRouterService } from './model-router.service';

const router = new ModelRouterService();

describe('ModelRouterService.decide — 模型路由决策', () => {
  it('forcedTier 直接返回该档', () => {
    expect(router.decide('anything', { forcedTier: 'opus' }).tier).toBe('opus');
    expect(router.decide('anything', { forcedTier: 'haiku' }).tier).toBe('haiku');
  });

  it('hint best/fast 覆盖启发式', () => {
    expect(router.decide('hi', { hint: 'best' }).tier).toBe('opus');
    expect(router.decide('do a full multi-step launch', { hint: 'fast' }).tier).toBe('haiku');
  });

  it('多步/复杂请求 → opus', () => {
    expect(router.decide('帮我做完整上架流程').tier).toBe('opus');
    expect(router.decide('step by step 系统设计这个架构').tier).toBe('opus');
  });

  it('超长 prompt → opus', () => {
    expect(router.decide('x'.repeat(900)).tier).toBe('opus');
  });

  it('分析/创意/代码 → sonnet', () => {
    expect(router.decide('分析一下这个产品的竞争对手对比').tier).toBe('sonnet');
    expect(router.decide('帮我起一个吸引人的标题文案').tier).toBe('sonnet');
    expect(router.decide('```sql\nSELECT * FROM x\n```').tier).toBe('sonnet');
  });

  it('简单短查询 → haiku', () => {
    expect(router.decide('有哪些颜色').tier).toBe('haiku');
    expect(router.decide('what is the price').tier).toBe('haiku');
  });

  it('返回 model id 与 tier 对应', () => {
    // 当配置了 LLM_MODEL_OVERRIDE(如生产 .env 的 qwen-max)，所有档位折叠到同一模型；
    // 否则走默认的 claude-* tier 映射。两种配置都应正确。
    const override = process.env.LLM_MODEL_OVERRIDE?.trim();
    if (override) {
      expect(router.decide('hi', { forcedTier: 'haiku' }).model).toBe(override);
      expect(router.decide('hi', { forcedTier: 'sonnet' }).model).toBe(override);
      expect(router.decide('hi', { forcedTier: 'opus' }).model).toBe(override);
    } else {
      expect(router.decide('hi', { forcedTier: 'haiku' }).model).toContain('haiku');
      expect(router.decide('hi', { forcedTier: 'sonnet' }).model).toContain('sonnet');
      expect(router.decide('hi', { forcedTier: 'opus' }).model).toContain('opus');
    }
  });

  it('signals 携带长度 + 特征标记', () => {
    const d = router.decide('帮我分析对比这两个产品');
    expect(d.signals.length).toBeGreaterThan(0);
    expect(d.signals.has_analysis).toBe(true);
  });
});

describe('ModelRouterService.estimate — token / 成本估算', () => {
  it('token ≈ 字符数/4', () => {
    const e = router.estimate('x'.repeat(400), 'haiku');
    expect(e.tokens).toBe(100);
  });

  it('opus 比 haiku 贵', () => {
    const text = 'x'.repeat(4000);
    expect(router.estimate(text, 'opus').usd).toBeGreaterThan(router.estimate(text, 'haiku').usd);
  });

  it('成本随长度线性增长', () => {
    const short = router.estimate('x'.repeat(400), 'sonnet').usd;
    const long = router.estimate('x'.repeat(4000), 'sonnet').usd;
    expect(long).toBeGreaterThan(short * 9);
  });
});

describe('ModelRouterService.pickForTool — 工具档位组合', () => {
  it('工具 baseline=opus 时即使简单 prompt 也至少 opus', () => {
    const d = router.pickForTool('opus', 'short');
    expect(d.tier).toBe('opus');
  });

  it('无 baseline 时退回 prompt 决策', () => {
    const d = router.pickForTool(undefined, '帮我做完整上架一条龙');
    expect(d.tier).toBe('opus');
  });

  it('baseline 与 prompt 取较高档', () => {
    // baseline sonnet + 简单 prompt(haiku) → sonnet
    const d = router.pickForTool('sonnet', '有哪些');
    expect(['sonnet', 'opus']).toContain(d.tier);
  });

  it('forcedTier 透传', () => {
    const d = router.pickForTool('haiku', 'anything', { forcedTier: 'opus' });
    expect(d.tier).toBe('opus');
  });
});
