import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PromptLibraryService } from './library.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * /prompt-lab/prompts — 租户级 Prompt 库（CRUD + 版本 + 部署 + diff + A/B）
 *
 * 路由顺序注意：
 *   /prompts/:id/diff、/prompts/:id/versions、/prompts/:id/deploy、/prompts/:id/ab-tests
 *   都先于 catch-all /prompts/:id 写在前面，Nest 内部按定义顺序匹配，确保
 *   特定子路由不会被 /:id 吞掉。
 */
@ApiTags('prompt-lab')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('prompt-lab')
export class PromptLibraryController {
  constructor(private readonly lib: PromptLibraryService) {}

  // ─── List / Create ───

  @Get('prompts')
  list(
    @CurrentUser() user: AuthUser,
    @Query('category') category?: string,
    @Query('q') q?: string,
  ) {
    return this.lib.listEntries(user.tenantId, { category, q });
  }

  @Post('prompts')
  create(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      name: string;
      category: string;
      description?: string;
      initialContent?: string;
      metadata?: any;
    },
  ) {
    return this.lib.createEntry({
      tenantId: user.tenantId,
      userId: user.userId,
      name: body.name,
      category: body.category,
      description: body.description,
      initialContent: body.initialContent,
      metadata: body.metadata,
    });
  }

  // ─── Specific sub-routes (declared BEFORE /:id) ───

  @Get('prompts/:id/diff')
  diff(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.lib.diffVersions(user.tenantId, id, from, to);
  }

  @Get('prompts/:id/ab-tests')
  listAb(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lib.listAbTests(user.tenantId, id);
  }

  @Get('prompts/:id/stats')
  stats(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lib.getUsageStats(user.tenantId, id);
  }

  @Post('prompts/:id/versions')
  addVersion(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { content: string; metadata?: any; deploy?: boolean; commitMessage?: string },
  ) {
    return this.lib.createVersion({
      tenantId: user.tenantId,
      userId: user.userId,
      promptId: id,
      content: body.content,
      metadata: body.metadata,
      deploy: body.deploy,
      commitMessage: body.commitMessage,
    });
  }

  @Post('prompts/:id/deploy')
  deploy(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { versionId: string },
  ) {
    return this.lib.deployVersion(user.tenantId, id, body.versionId);
  }

  @Post('prompts/:id/ab-test')
  createAb(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { variantA: string; variantB: string; sampleSize?: number },
  ) {
    return this.lib.createAbTest({
      tenantId: user.tenantId,
      promptId: id,
      variantA: body.variantA,
      variantB: body.variantB,
      sampleSize: body.sampleSize ?? 20,
    });
  }

  // ─── Generic /:id LAST ───

  @Get('prompts/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lib.getEntry(user.tenantId, id);
  }

  @Delete('prompts/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.lib.deleteEntry(user.tenantId, id);
  }
}
