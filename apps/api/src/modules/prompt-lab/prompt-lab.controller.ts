import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PromptLabService } from './prompt-lab.service';
import { PromptComposerService, ComposeSpec } from './prompt-composer.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import type { OptimizeCase, OptimizeOptions } from './prompt-optimizer.service';
import type { SelectOptions } from './few-shot-selector.service';

@ApiTags('prompt-lab')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('prompt-lab')
export class PromptLabController {
  constructor(
    private readonly lab: PromptLabService,
    private readonly composer: PromptComposerService,
  ) {}

  // ─── 模板工具 ───

  @Post('analyze')
  analyze(@Body() body: { template: string }) {
    return this.lab.analyzeTemplate(body.template ?? '');
  }

  /** 预览一次分段组装结果（不落库，前端实时预览用） */
  @Post('compose')
  compose(@Body() body: ComposeSpec & { maxTokens?: number }) {
    if (body.maxTokens) {
      return this.composer.composeWithinBudget(body, body.maxTokens);
    }
    return this.composer.compose(body);
  }

  // ─── 少样本池 ───

  @Get('pools')
  listPools(@CurrentUser() user: AuthUser) {
    return this.lab.listPools(user.tenantId);
  }

  @Post('pools')
  createPool(
    @CurrentUser() user: AuthUser,
    @Body() body: { name: string; description?: string; promptKey?: string },
  ) {
    return this.lab.createPool({ name: body.name, description: body.description, promptKey: body.promptKey, tenantId: user.tenantId });
  }

  @Get('pools/:id')
  getPool(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lab.getPool(user.tenantId, id);
  }

  @Post('pools/:id/examples')
  addExamples(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { examples: { input: string; output: string; tags?: string[]; quality?: number }[] },
  ) {
    return this.lab.addExamples(user.tenantId, id, body.examples ?? []);
  }

  @Delete('examples/:id')
  deleteExample(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lab.deleteExample(user.tenantId, id);
  }

  /** 从某池为 query 动态选 few-shot 例子 */
  @Post('pools/:id/select')
  selectExamples(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { query: string; options?: SelectOptions },
  ) {
    return this.lab.selectExamples(user.tenantId, id, body.query, body.options ?? {});
  }

  // ─── 自动优化 ───

  @Post('optimize')
  optimize(
    @CurrentUser() user: AuthUser,
    @Body()
    body: { promptKey?: string; basePrompt: string; cases: OptimizeCase[]; options?: OptimizeOptions },
  ) {
    return this.lab.runOptimization({
      tenantId: user.tenantId,
      userId: user.userId,
      promptKey: body.promptKey,
      basePrompt: body.basePrompt,
      cases: body.cases,
      options: body.options,
    });
  }

  @Get('optimize/runs')
  listRuns(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.lab.listOptimizationRuns(user.tenantId, limit ? parseInt(limit, 10) : 20);
  }

  @Get('optimize/runs/:id')
  getRun(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lab.getOptimizationRun(user.tenantId, id);
  }
}
