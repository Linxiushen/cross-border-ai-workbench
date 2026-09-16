import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsString, IsUrl } from 'class-validator';
import { WebhookService } from './webhook.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class CreateWebhookDto {
  @IsUrl({ require_protocol: true })
  url!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  events!: string[];
}

@ApiTags('webhook')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('webhooks')
export class WebhookController {
  constructor(private readonly hooks: WebhookService) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWebhookDto) {
    return this.hooks.createSubscription(user.tenantId, dto.url, dto.events);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.hooks.list(user.tenantId);
  }

  @Get(':id/deliveries')
  deliveries(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.hooks.listDeliveries(user.tenantId, id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.hooks.remove(user.tenantId, id);
  }

  /** Dev convenience: 测试触发一个事件 */
  @Post('test-emit/:eventType')
  testEmit(@CurrentUser() user: AuthUser, @Param('eventType') eventType: string, @Body() body: any) {
    return this.hooks.emit(user.tenantId, eventType, body);
  }

  /** 重投一条历史 delivery（Stripe 风格：保留原始 record，新建一条 redelivery） */
  @Post('deliveries/:deliveryId/redeliver')
  redeliver(@CurrentUser() user: AuthUser, @Param('deliveryId') deliveryId: string) {
    return this.hooks.redeliver(user.tenantId, deliveryId);
  }

  /** 一键重投某 subscription 下所有失败的 delivery */
  @Post(':id/redeliver-failed')
  redeliverFailed(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.hooks.redeliverAllFailed(user.tenantId, id);
  }
}
