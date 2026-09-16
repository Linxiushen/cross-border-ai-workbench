import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * WizardService —— 5 步入门向导的服务层。
 *
 * 状态对象 (OnboardingState) 是按 **用户**（而不是租户）维度存放的：
 *   - 一个 tenant 里多个成员都会各自看到向导
 *   - userId 同时充当 PK，简化 upsert 写法
 *
 * 5 个步骤（与前端 page.tsx 严格对齐）：
 *   1. brand setup           → /settings/branding
 *   2. connect integration   → /settings/integrations
 *   3. invite team           → /settings/admin（成员管理）
 *   4. first agent run       → /chat
 *   5. complete              → /dashboard
 *
 * 设计取舍：
 *   - completedSteps 用 Json (number[])。Prisma SQLite / Postgres 双兼容，
 *     不依赖 Int[]（pg-only）和 enum；旧 DB 也能跑测试。
 *   - 我们既追踪「explicit flags」（brandFilled / integrationConnected / ...）
 *     也提供 `checklist()` —— 它在 flag 没翻时会回退去看 *真实数据*：
 *     比如 TenantTheme 有行 → brand 视作 done。这样用户在向导外完成
 *     某步（直接去 /settings/branding 改了 logo）也能被识别。
 */
@Injectable()
export class WizardService {
  private readonly logger = new Logger(WizardService.name);

  /** 步骤总数 —— 与 page.tsx 同步；硬编码比 enum 更适合 5 步固定向导。 */
  static readonly TOTAL_STEPS = 5;

  constructor(private readonly prisma: PrismaService) {}

  // ─── state ───────────────────────────────────────────────────────────

  /**
   * 取或建当前用户的 OnboardingState。
   * 第一次访问 /onboarding 时会自动落库（currentStep=1，无 completedSteps）。
   */
  async getOrCreateState(userId: string, tenantId: string) {
    // upsert(原子) 而非 find-then-create —— 两个并发请求(前端首屏并行拉 onboarding/checklist +
    // onboarding/state, 或 React 双挂载)会同时 findUnique 落空再 create, 触发 id 唯一约束 500。
    return this.prisma.onboardingState.upsert({
      where: { id: userId },
      update: {},
      create: {
        id: userId,
        tenantId,
        currentStep: 1,
        completedSteps: [],
      },
    });
  }

  /**
   * 返回向导状态 + 派生字段（progressPercent, isComplete）。
   * 前端进度条直接消费 progressPercent。
   */
  async state(userId: string, tenantId: string) {
    const s = await this.getOrCreateState(userId, tenantId);
    const completed = this.normalizeCompleted(s.completedSteps);
    return {
      userId: s.id,
      tenantId: s.tenantId,
      currentStep: s.currentStep,
      completedSteps: completed,
      brandFilled: s.brandFilled,
      integrationConnected: s.integrationConnected,
      teamInvited: s.teamInvited,
      firstAgentCall: s.firstAgentCall,
      completedAt: s.completedAt,
      isComplete: !!s.completedAt,
      progressPercent: Math.round((completed.length / WizardService.TOTAL_STEPS) * 100),
      totalSteps: WizardService.TOTAL_STEPS,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  }

  // ─── advance / skip ──────────────────────────────────────────────────

  /**
   * 推进到 step。语义：把 step 标成 done、把 currentStep 设为 step+1
   * （但不超过 TOTAL_STEPS）。
   *
   * 同时根据 step 翻 explicit flag：
   *   step 1 → brandFilled
   *   step 2 → integrationConnected
   *   step 3 → teamInvited
   *   step 4 → firstAgentCall
   *   step 5 → completedAt = now
   */
  async advance(userId: string, tenantId: string, step: number) {
    if (!Number.isInteger(step) || step < 1 || step > WizardService.TOTAL_STEPS) {
      throw new BadRequestException(`step must be 1..${WizardService.TOTAL_STEPS}`);
    }
    await this.getOrCreateState(userId, tenantId);
    const s = await this.prisma.onboardingState.findUnique({ where: { id: userId } });
    if (!s) throw new BadRequestException('state missing');

    const completed = this.normalizeCompleted(s.completedSteps);
    if (!completed.includes(step)) completed.push(step);
    completed.sort((a, b) => a - b);

    const flagUpdate: Record<string, any> = {};
    if (step === 1) flagUpdate.brandFilled = true;
    if (step === 2) flagUpdate.integrationConnected = true;
    if (step === 3) flagUpdate.teamInvited = true;
    if (step === 4) flagUpdate.firstAgentCall = true;
    if (step === WizardService.TOTAL_STEPS) flagUpdate.completedAt = new Date();

    const nextCurrent = Math.min(step + 1, WizardService.TOTAL_STEPS);

    const updated = await this.prisma.onboardingState.update({
      where: { id: userId },
      data: {
        completedSteps: completed,
        currentStep: nextCurrent,
        ...flagUpdate,
      },
    });

    this.logger.log(`user=${userId} advanced to step=${step} (current=${nextCurrent})`);
    return this.shape(updated);
  }

  /**
   * 一键完成 —— 把 5 步全部标 done、completedAt = now。
   * 用户点最后一步 "完成入门" 按钮时调用；也允许 "Skip all" 调用。
   */
  async complete(userId: string, tenantId: string) {
    await this.getOrCreateState(userId, tenantId);
    const allSteps = Array.from({ length: WizardService.TOTAL_STEPS }, (_, i) => i + 1);
    const updated = await this.prisma.onboardingState.update({
      where: { id: userId },
      data: {
        completedSteps: allSteps,
        currentStep: WizardService.TOTAL_STEPS,
        brandFilled: true,
        integrationConnected: true,
        teamInvited: true,
        firstAgentCall: true,
        completedAt: new Date(),
      },
    });
    this.logger.log(`user=${userId} completed onboarding`);
    return this.shape(updated);
  }

  // ─── checklist ───────────────────────────────────────────────────────

  /**
   * 返回 5 个步骤的清单，每一项都带 done/pending 状态、CTA。
   *
   * done 判定优先用 explicit flag；如果 flag 是 false，再去看真实数据
   * （比如 TenantTheme 是否存在），这样"在向导外完成"也算数。
   */
  async checklist(userId: string, tenantId: string) {
    const s = await this.getOrCreateState(userId, tenantId);
    const completed = this.normalizeCompleted(s.completedSteps);

    // 真实数据 fallback：用 count 而不是 findUnique，避免选项缺失时报错。
    const [themeCount, sellerCount, memberCount, msgCount] = await Promise.all([
      this.prisma.tenantTheme.count({ where: { tenantId } }).catch(() => 0),
      this.prisma.sellerAccount.count({ where: { tenantId } }).catch(() => 0),
      this.prisma.membership.count({ where: { tenantId } }).catch(() => 0),
      this.prisma.message
        .count({ where: { conversation: { tenantId }, role: 'user' } })
        .catch(() => 0),
    ]);

    const items = [
      {
        step: 1,
        id: 'brand',
        title: '设置品牌',
        description: '上传 logo、定制主色，让工作台变成你的品牌',
        done: s.brandFilled || themeCount > 0 || completed.includes(1),
        cta: { label: '去设置', href: '/settings/branding' },
      },
      {
        step: 2,
        id: 'integration',
        title: '连接店铺集成',
        description: '绑定 Amazon / TikTok Shop，让 Agent 读真实数据',
        done: s.integrationConnected || sellerCount > 0 || completed.includes(2),
        cta: { label: '去集成', href: '/settings/integrations' },
      },
      {
        step: 3,
        id: 'team',
        title: '邀请团队成员',
        description: '把同事拉进 workspace，一起协作',
        done: s.teamInvited || memberCount > 1 || completed.includes(3),
        cta: { label: '邀请成员', href: '/settings/admin' },
      },
      {
        step: 4,
        id: 'agent',
        title: '运行第一次 AI 对话',
        description: '在 Chat 里向 Neptune Agent 提一个问题',
        done: s.firstAgentCall || msgCount > 0 || completed.includes(4),
        cta: { label: '去 Chat', href: '/chat' },
      },
      {
        step: 5,
        id: 'complete',
        title: '完成入门',
        description: '搞定！前往 dashboard 开始你的工作',
        done: !!s.completedAt || completed.includes(5),
        cta: { label: '去 Dashboard', href: '/dashboard' },
      },
    ];

    const doneCount = items.filter((i) => i.done).length;
    return {
      items,
      doneCount,
      totalSteps: items.length,
      progressPercent: Math.round((doneCount / items.length) * 100),
      isComplete: !!s.completedAt,
    };
  }

  // ─── helpers ─────────────────────────────────────────────────────────

  /** completedSteps 是 Json (number[])。从 DB 读出来时可能是 null/任意值，统一成 number[]。 */
  private normalizeCompleted(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x): x is number => typeof x === 'number' && Number.isInteger(x))
      .filter((x) => x >= 1 && x <= WizardService.TOTAL_STEPS);
  }

  private shape(s: any) {
    return {
      userId: s.id,
      tenantId: s.tenantId,
      currentStep: s.currentStep,
      completedSteps: this.normalizeCompleted(s.completedSteps),
      brandFilled: s.brandFilled,
      integrationConnected: s.integrationConnected,
      teamInvited: s.teamInvited,
      firstAgentCall: s.firstAgentCall,
      completedAt: s.completedAt,
      isComplete: !!s.completedAt,
      progressPercent: Math.round(
        (this.normalizeCompleted(s.completedSteps).length / WizardService.TOTAL_STEPS) * 100,
      ),
      totalSteps: WizardService.TOTAL_STEPS,
    };
  }
}
