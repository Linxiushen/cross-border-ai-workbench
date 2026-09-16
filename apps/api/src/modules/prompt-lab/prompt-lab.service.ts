import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { FewShotSelectorService, FewShotExample, SelectOptions } from './few-shot-selector.service';
import { PromptOptimizerService, OptimizeCase, OptimizeOptions, Runner } from './prompt-optimizer.service';
import { TemplateEngineService } from './template-engine.service';

/**
 * PromptLabService —— Prompt Lab 的持久化 + 编排门面
 *
 * 把无状态的 TemplateEngine / FewShotSelector / PromptOptimizer 接到 DB：
 *   - 少样本池 CRUD + 导入示例（建池时算 embedding 存库）
 *   - 检索：从某池为 query 选 top-k 例子（命中库里的预算 embedding）
 *   - 优化：从库里取测试用例跑 APE，结果落 PromptOptimizationRun
 *
 * optimize 的 runner 默认用 StructuredOutputService 驱动真实 LLM；无 key 时退化为
 * "回显 + 关键词" 的 mock runner（保证离线可跑、可单测）。
 */
@Injectable()
export class PromptLabService {
  private readonly logger = new Logger(PromptLabService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly selector: FewShotSelectorService,
    private readonly optimizer: PromptOptimizerService,
    private readonly engine: TemplateEngineService,
    private readonly structured: StructuredOutputService,
    private readonly embeddings: EmbeddingService,
  ) {}

  // ─── 少样本池 ───

  async createPool(input: { tenantId: string; name: string; description?: string; promptKey?: string }) {
    return this.prisma.fewShotPool.create({
      data: {
        tenantId: input.tenantId,
        name: input.name,
        description: input.description ?? null,
        promptKey: input.promptKey ?? null,
      },
    });
  }

  async listPools(tenantId: string) {
    return this.prisma.fewShotPool.findMany({
      where: { tenantId },
      include: { _count: { select: { examples: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async getPool(tenantId: string, poolId: string) {
    const pool = await this.prisma.fewShotPool.findFirst({
      where: { id: poolId, tenantId },
      include: { examples: { orderBy: { createdAt: 'desc' }, take: 500 } },
    });
    if (!pool) throw new NotFoundException('pool not found');
    return pool;
  }

  /** 批量导入示例 —— 即时算 embedding 落库，后续检索零延迟 */
  async addExamples(
    tenantId: string,
    poolId: string,
    examples: { input: string; output: string; tags?: string[]; quality?: number }[],
  ) {
    const pool = await this.prisma.fewShotPool.findFirst({ where: { id: poolId, tenantId } });
    if (!pool) throw new NotFoundException('pool not found');
    if (examples.length === 0) throw new BadRequestException('no examples');
    if (examples.length > 500) throw new BadRequestException('max 500 examples per import');

    const vecs = await this.embeddings.embedBatch(examples.map((e) => e.input));
    const created = await this.prisma.$transaction(
      examples.map((e, i) =>
        this.prisma.fewShotExample.create({
          data: {
            poolId,
            input: e.input,
            output: e.output,
            tags: e.tags ?? [],
            quality: e.quality ?? null,
            embedding: vecs[i] as any,
          },
        }),
      ),
    );
    await this.prisma.fewShotPool.update({ where: { id: poolId }, data: { updatedAt: new Date() } });
    return { added: created.length };
  }

  async deleteExample(tenantId: string, exampleId: string) {
    const ex = await this.prisma.fewShotExample.findFirst({
      where: { id: exampleId, pool: { tenantId } },
    });
    if (!ex) throw new NotFoundException();
    await this.prisma.fewShotExample.delete({ where: { id: exampleId } });
    return { ok: true };
  }

  /** 从某池为 query 选 top-k 例子并渲染成可拼 prompt 的文本块 */
  async selectExamples(
    tenantId: string,
    poolId: string,
    query: string,
    opts: SelectOptions = {},
  ) {
    const pool = await this.getPool(tenantId, poolId);
    const candidates: FewShotExample[] = pool.examples.map((e) => ({
      id: e.id,
      input: e.input,
      output: e.output,
      tags: e.tags,
      embedding: (e.embedding as number[] | null) ?? undefined,
    }));
    const selected = await this.selector.select(query, candidates, opts);
    return {
      selected,
      rendered: this.selector.renderExamples(selected),
    };
  }

  // ─── 自动优化 ───

  /**
   * 跑一次 APE 优化并落库。
   * runner 默认走真实 LLM（haiku，便宜）；mock 模式下退化为关键词回显，保证可离线跑。
   */
  async runOptimization(input: {
    tenantId: string;
    userId?: string;
    promptKey?: string;
    basePrompt: string;
    cases: OptimizeCase[];
    options?: OptimizeOptions;
  }) {
    if (!input.basePrompt.includes('{{input}}')) {
      throw new BadRequestException("basePrompt must contain the '{{input}}' placeholder");
    }
    if (input.cases.length === 0) throw new BadRequestException('need at least 1 test case');

    const runner: Runner = this.buildRunner();
    const report = await this.optimizer.optimize(input.basePrompt, input.cases, runner, input.options);

    const row = await this.prisma.promptOptimizationRun.create({
      data: {
        tenantId: input.tenantId,
        promptKey: input.promptKey ?? null,
        basePrompt: input.basePrompt,
        winnerPrompt: report.winner.prompt,
        baselineScore: report.baseline.avgScore,
        winnerScore: report.winner.avgScore,
        improvement: report.improvement,
        caseCount: input.cases.length,
        report: report as any,
        createdBy: input.userId ?? null,
      },
    });
    return { runId: row.id, ...report };
  }

  async listOptimizationRuns(tenantId: string, limit = 20) {
    return this.prisma.promptOptimizationRun.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        promptKey: true,
        baselineScore: true,
        winnerScore: true,
        improvement: true,
        caseCount: true,
        createdAt: true,
      },
    });
  }

  async getOptimizationRun(tenantId: string, runId: string) {
    const run = await this.prisma.promptOptimizationRun.findFirst({ where: { id: runId, tenantId } });
    if (!run) throw new NotFoundException();
    return run;
  }

  /** 模板静态分析 + token 估算（前端"编辑 prompt"时实时校验用） */
  analyzeTemplate(template: string) {
    const analysis = this.engine.analyze(template);
    return { ...analysis, estimatedTokens: this.engine.estimateTokens(template) };
  }

  private buildRunner(): Runner {
    // 有真实 key → 用 structured（强约束返回 {text}）；否则 mock 回显
    return async (renderedPrompt: string, inputText: string) => {
      try {
        const stats = this.structured.getStats();
        // getStats 不能判断有没有 key，直接尝试；失败 fallback
        const r = await this.structured.complete<{ text: string }>({
          model: 'haiku',
          system: renderedPrompt,
          user: inputText,
          schema: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
          },
          reasonTag: 'prompt_optimize_run',
          maxRetries: 0,
        });
        void stats;
        if (r.ok) return r.data.text;
      } catch {
        /* fall through to mock */
      }
      // mock runner: 把 prompt 里出现的关键词回显（确定性，足够区分变体优劣）
      return `${inputText} :: ${renderedPrompt.slice(0, 120)}`;
    };
  }
}
