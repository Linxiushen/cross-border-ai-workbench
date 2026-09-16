import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { GuardContext } from './guards/types';
import {
  GuardrailPipelineService,
  GuardrailPolicy,
  GuardrailRunResult,
  DEFAULT_POLICY,
} from './guardrail-pipeline.service';

/**
 * GuardrailService —— policy 持久化 + 违规审计 + 对外 evaluate 门面
 *
 * 别的模块（listing 生成、email 文案、chat 输出）调 evaluate(text, {tenantId, source})，
 * 自动加载该租户的默认/指定 policy，跑 pipeline，落审计日志，返回处理后的输出。
 */
@Injectable()
export class GuardrailService {
  private readonly logger = new Logger(GuardrailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: GuardrailPipelineService,
  ) {}

  // ─── policy CRUD ───

  async createPolicy(input: {
    tenantId: string;
    name: string;
    description?: string;
    guards: GuardrailPolicy;
    bannedPhrases?: string[];
    competitorNames?: string[];
    isDefault?: boolean;
  }) {
    this.validateGuardMap(input.guards);
    if (input.isDefault) await this.clearDefault(input.tenantId);
    return this.prisma.guardrailPolicy.create({
      data: {
        tenantId: input.tenantId,
        name: input.name,
        description: input.description ?? null,
        guards: input.guards as any,
        bannedPhrases: input.bannedPhrases ?? [],
        competitorNames: input.competitorNames ?? [],
        isDefault: input.isDefault ?? false,
      },
    });
  }

  async updatePolicy(
    tenantId: string,
    id: string,
    patch: Partial<{
      description: string;
      guards: GuardrailPolicy;
      bannedPhrases: string[];
      competitorNames: string[];
      isDefault: boolean;
      enabled: boolean;
    }>,
  ) {
    const existing = await this.prisma.guardrailPolicy.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException();
    if (patch.guards) this.validateGuardMap(patch.guards);
    if (patch.isDefault) await this.clearDefault(tenantId);
    return this.prisma.guardrailPolicy.update({
      where: { id },
      data: {
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.guards ? { guards: patch.guards as any } : {}),
        ...(patch.bannedPhrases ? { bannedPhrases: patch.bannedPhrases } : {}),
        ...(patch.competitorNames ? { competitorNames: patch.competitorNames } : {}),
        ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      },
    });
  }

  listPolicies(tenantId: string) {
    return this.prisma.guardrailPolicy.findMany({ where: { tenantId }, orderBy: { updatedAt: 'desc' } });
  }

  async deletePolicy(tenantId: string, id: string) {
    const p = await this.prisma.guardrailPolicy.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException();
    await this.prisma.guardrailPolicy.delete({ where: { id } });
    return { ok: true };
  }

  listGuards() {
    return this.pipeline.listGuards();
  }

  /** 不落库的纯试跑（前端"测试 policy"按钮用） */
  dryRun(text: string, guards: GuardrailPolicy, ctx: GuardContext = {}): GuardrailRunResult & { riskScore: number } {
    const result = this.pipeline.run(text, guards, ctx);
    return { ...result, riskScore: this.pipeline.riskScore(result) };
  }

  /**
   * 主入口：用租户的 policy 评估一段输出，落审计日志。
   * policyId 不给则用该租户的默认 policy；都没有则用平台 DEFAULT_POLICY（不落特定 policyId）。
   */
  async evaluate(input: {
    tenantId: string;
    text: string;
    source?: string;
    userId?: string;
    policyId?: string;
    extraContext?: Partial<GuardContext>;
  }): Promise<GuardrailRunResult & { riskScore: number; policyId: string | null }> {
    const policyRow = input.policyId
      ? await this.prisma.guardrailPolicy.findFirst({ where: { id: input.policyId, tenantId: input.tenantId } })
      : await this.prisma.guardrailPolicy.findFirst({
          where: { tenantId: input.tenantId, isDefault: true, enabled: true },
        });

    const guards = (policyRow?.guards as GuardrailPolicy) ?? DEFAULT_POLICY;
    const ctx: GuardContext = {
      bannedPhrases: policyRow?.bannedPhrases ?? [],
      competitorNames: policyRow?.competitorNames ?? [],
      ...input.extraContext,
    };

    const result = this.pipeline.run(input.text, guards, ctx);
    const riskScore = this.pipeline.riskScore(result);

    // 只在有违规时落库（allow 且无违规不写，省存储）
    if (result.violations.length > 0 || result.action !== 'allow') {
      await this.prisma.guardrailViolation
        .create({
          data: {
            tenantId: input.tenantId,
            policyId: policyRow?.id ?? null,
            source: input.source ?? 'api',
            action: result.action,
            riskScore,
            blockedBy: result.blockedBy,
            violations: result.violations as any,
            textSample: input.text.slice(0, 200),
            userId: input.userId ?? null,
          },
        })
        .catch((e) => this.logger.warn(`failed to log violation: ${e.message}`));
    }

    return { ...result, riskScore, policyId: policyRow?.id ?? null };
  }

  // ─── 审计查询 ───

  listViolations(tenantId: string, opts: { action?: string; limit?: number } = {}) {
    return this.prisma.guardrailViolation.findMany({
      where: { tenantId, ...(opts.action ? { action: opts.action } : {}) },
      orderBy: { createdAt: 'desc' },
      take: opts.limit ?? 100,
    });
  }

  async violationStats(tenantId: string, days = 30) {
    const since = new Date(Date.now() - days * 86400_000);
    const rows = await this.prisma.guardrailViolation.findMany({
      where: { tenantId, createdAt: { gte: since } },
      select: { action: true, violations: true },
    });
    const byAction: Record<string, number> = {};
    const byCode: Record<string, number> = {};
    for (const r of rows) {
      byAction[r.action] = (byAction[r.action] ?? 0) + 1;
      for (const v of (r.violations as any[]) ?? []) {
        byCode[v.code] = (byCode[v.code] ?? 0) + 1;
      }
    }
    return {
      total: rows.length,
      byAction,
      topCodes: Object.entries(byCode)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([code, count]) => ({ code, count })),
    };
  }

  private validateGuardMap(guards: GuardrailPolicy) {
    const valid = new Set(this.pipeline.listGuards().map((g) => g.name));
    const validActions = new Set(['off', 'warn', 'redact', 'block']);
    for (const [name, action] of Object.entries(guards)) {
      if (!valid.has(name)) throw new BadRequestException(`unknown guard: ${name}`);
      if (!validActions.has(action)) throw new BadRequestException(`invalid action '${action}' for ${name}`);
    }
  }

  private async clearDefault(tenantId: string) {
    await this.prisma.guardrailPolicy.updateMany({
      where: { tenantId, isDefault: true },
      data: { isDefault: false },
    });
  }
}
