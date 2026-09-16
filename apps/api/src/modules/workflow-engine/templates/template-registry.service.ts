import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import { planExecution } from '../types';
import { BUILT_IN_TEMPLATES } from './library';
import type { TemplateBlueprint } from './template-types';

/**
 * TemplateRegistryService — 内置模板目录 + clone-to-workflow.
 *
 * 不落库 templates 表 (BUILT_IN_TEMPLATES 是静态资产);clone 时把 definition 复制到
 * 新 Workflow + WorkflowVersion(v1)。tenant 隔离落在 workflow.tenantId 上,模板本身全局共享。
 *
 * 设计意图:
 *   - 模板不可改 (避免 admin 误改影响所有 tenant);要改就 clone 后改自己的 workflow。
 *   - clone 接口接收 overrideName / overrideDescription / overrideInputsDefault,允许在弹窗里
 *     直接命名 + 预填默认输入,创建后跳到 builder 微调即可。
 *   - 提供 preview(key) 给 UI gallery 的"查看大图"弹窗用。
 */
@Injectable()
export class TemplateRegistryService {
  private readonly logger = new Logger(TemplateRegistryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 列表(可按 category 过滤) */
  list(category?: string): Array<Omit<TemplateBlueprint, 'definition'>> {
    return BUILT_IN_TEMPLATES.filter((t) => !category || t.category === category).map((t) => ({
      key: t.key,
      name: t.name,
      category: t.category,
      shortDescription: t.shortDescription,
      longDescription: t.longDescription,
      estimatedDurationSec: t.estimatedDurationSec,
      difficulty: t.difficulty,
      tags: t.tags,
      icon: t.icon,
      highlights: t.highlights,
      inputsForm: t.inputsForm,
    }));
  }

  /** 完整模板(含 definition)给 preview / 调试 */
  preview(key: string): TemplateBlueprint {
    const t = BUILT_IN_TEMPLATES.find((x) => x.key === key);
    if (!t) throw new NotFoundException(`template ${key} not found`);
    return t;
  }

  /** 列分类与每分类计数,UI 侧栏用 */
  categories(): Array<{ key: string; count: number }> {
    const map = new Map<string, number>();
    for (const t of BUILT_IN_TEMPLATES) {
      map.set(t.category, (map.get(t.category) ?? 0) + 1);
    }
    return Array.from(map.entries()).map(([key, count]) => ({ key, count }));
  }

  /**
   * Clone 模板为 tenant 内的新 Workflow + v1 WorkflowVersion(草稿态).
   * 不自动激活,跳到 builder 让用户先调参后点 Activate。
   */
  async clone(input: {
    tenantId: string;
    userId: string;
    templateKey: string;
    overrideName?: string;
    overrideDescription?: string;
  }) {
    const template = this.preview(input.templateKey);
    // sanity check DAG
    try {
      planExecution(template.definition);
    } catch (e: any) {
      throw new BadRequestException(`template ${input.templateKey} has invalid DAG: ${e.message}`);
    }

    const name = (input.overrideName ?? template.name).trim().slice(0, 120);
    const description = (input.overrideDescription ?? template.shortDescription).slice(0, 500);

    return this.prisma.$transaction(async (tx) => {
      const wf = await tx.workflow.create({
        data: {
          tenantId: input.tenantId,
          userId: input.userId,
          name,
          description,
          status: 'draft',
        },
      });
      await tx.workflowVersion.create({
        data: {
          workflowId: wf.id,
          version: 1,
          definition: template.definition as any,
          createdBy: input.userId,
        },
      });
      this.logger.log(`Cloned template ${input.templateKey} → workflow ${wf.id} for tenant ${input.tenantId}`);
      return { ...wf, fromTemplate: input.templateKey };
    });
  }
}
