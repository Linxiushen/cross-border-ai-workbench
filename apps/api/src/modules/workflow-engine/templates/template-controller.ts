import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TemplateRegistryService } from './template-registry.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../../common/current-user.decorator';

/**
 * 模板目录 + clone REST 接口 —— mounted at /workflow-engine/templates.
 *
 * 路由注意: 静态路由('categories', ':key/preview', ':key/clone') 全部声明在
 * 通用 :key 路由之前,避免 Nest 把 `categories` 当成模板 key 去查。
 */
@ApiTags('workflow-engine-templates')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine/templates')
export class TemplateController {
  constructor(private readonly registry: TemplateRegistryService) {}

  @Get()
  list(@Query('category') category?: string) {
    return this.registry.list(category);
  }

  @Get('categories')
  categories() {
    return this.registry.categories();
  }

  @Get(':key/preview')
  preview(@Param('key') key: string) {
    return this.registry.preview(key);
  }

  @Post(':key/clone')
  clone(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Body() body: { name?: string; description?: string } = {},
  ) {
    return this.registry.clone({
      tenantId: user.tenantId,
      userId: user.userId,
      templateKey: key,
      overrideName: body.name,
      overrideDescription: body.description,
    });
  }
}
