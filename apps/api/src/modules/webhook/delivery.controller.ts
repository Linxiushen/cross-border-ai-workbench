import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { DeliveryService } from './delivery.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/* ──────────────────────────── DTOs ──────────────────────────── */

/**
 * DTO 校验只覆盖结构层面。
 * 业务校验 (private IP rejection, SSRF guard, length budgets) 全部在 service 内做 ——
 * 避免 class-validator 自定义 decorator 散落在两处。
 */
export class CreateEndpointDto {
  @IsUrl({ require_protocol: true, require_tld: false, protocols: ['http', 'https'] })
  url!: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'At least one event must be selected' })
  @ArrayMaxSize(64, { message: 'Cannot subscribe to more than 64 events' })
  @IsString({ each: true })
  @Matches(/^[a-z][a-z0-9_.-]{1,63}$/, {
    each: true,
    message: 'Event names must be lowercase a-z, digits, `.`, `-`, `_`',
  })
  events!: string[];

  @IsOptional()
  @IsString()
  @Matches(/^[\p{L}\p{N} ._-]{0,80}$/u, {
    message: 'Description contains illegal characters',
  })
  description?: string;
}

export class UpdateEndpointDto {
  @IsOptional()
  @IsUrl({ require_protocol: true, require_tld: false, protocols: ['http', 'https'] })
  url?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(64)
  @IsString({ each: true })
  events?: string[];

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  description?: string;
}

export class TestEventDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9_.-]{1,63}$/)
  event?: string;

  @IsOptional()
  payload?: Record<string, unknown>;
}

/**
 * 用户在 UI 上粘贴一份 `X-Neptune-Signature` 头 + raw body 后让服务端解释失败原因。
 * 不暴露明文 secret，只返回结构化诊断结果。
 */
export class DebugSignatureDto {
  @IsString()
  signature!: string;

  @IsString()
  body!: string;
}

export class ListDeliveriesQuery {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsString()
  @ValidateIf((_, v) => v !== '' && v !== null && v !== undefined)
  @Matches(/^(pending|delivered|failed|dead)$/, {
    message: 'status must be one of pending|delivered|failed|dead',
  })
  status?: 'pending' | 'delivered' | 'failed' | 'dead';
}

/* ──────────────────────────── Controller ──────────────────────────── */

/**
 * Webhook Delivery Console
 *
 * 给租户后台用的 CRUD + 回看面板，挂在 `/webhook-endpoints` 之下避免和现有
 * `/webhooks` 公开订阅控制器 (`WebhookController`) 抢路由。
 *
 * 路由顺序约定：
 *   - 字面量路由 (e.g. `events`) 在 `:id` 之前声明，防止被 catch-all 截胡。
 *   - 双层嵌套的 deliveries / retry / test 也都用具名段，没有 catch-all。
 *
 * 认证：JwtAuthGuard → tenantId 全部来自 req.user，service 层做 row-level scoping。
 */
@ApiTags('webhook-console')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('webhook-endpoints')
export class DeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  /* ───── static / literal routes first (avoid /:id eating them) ───── */

  @Get('events')
  @ApiOperation({ summary: 'List well-known event types tenants can subscribe to.' })
  listEventCatalog() {
    return { events: DeliveryService.eventCatalog() };
  }

  @Get('stats')
  @ApiOperation({ summary: 'Tenant-wide aggregate stats for the console header.' })
  async stats(@CurrentUser() user: AuthUser) {
    return this.delivery.tenantStats(user.tenantId);
  }

  /* ───────────────────────── Endpoint CRUD ─────────────────────── */

  @Post()
  @ApiOperation({ summary: 'Register a new outgoing webhook endpoint.' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateEndpointDto) {
    return this.delivery.createEndpoint(user.tenantId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List webhook endpoints for the calling tenant.' })
  async list(@CurrentUser() user: AuthUser) {
    return this.delivery.listEndpoints(user.tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Fetch a single endpoint with summary metrics.' })
  async detail(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const ep = await this.delivery.getEndpoint(user.tenantId, id);
    if (!ep) throw new NotFoundException('endpoint not found');
    return ep;
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update endpoint URL / events / enabled flag.' })
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateEndpointDto,
  ) {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('At least one field must be provided');
    }
    return this.delivery.updateEndpoint(user.tenantId, id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete an endpoint (also discards pending deliveries).' })
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.delivery.deleteEndpoint(user.tenantId, id);
  }

  /* ─────────────────────── Deliveries panel ────────────────────── */

  @Get(':id/deliveries')
  @ApiOperation({ summary: 'Recent deliveries (newest first) for an endpoint.' })
  async deliveries(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() q: ListDeliveriesQuery,
  ) {
    return this.delivery.listDeliveries(user.tenantId, id, {
      limit: q.limit,
      cursor: q.cursor,
      status: q.status,
    });
  }

  @Get(':id/deliveries/:dId')
  @ApiOperation({ summary: 'Inspect a single delivery row including request/response body.' })
  async deliveryDetail(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('dId') dId: string,
  ) {
    return this.delivery.getDelivery(user.tenantId, id, dId);
  }

  @Post(':id/deliveries/:dId/retry')
  @HttpCode(202)
  @ApiOperation({ summary: 'Manually retry a specific delivery row.' })
  async retry(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('dId') dId: string,
  ) {
    return this.delivery.retryDelivery(user.tenantId, id, dId);
  }

  /* ─────────────────────── Signature debugger ──────────────────── */

  @Post(':id/debug-signature')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Explain why a captured X-Neptune-Signature header passes or fails against this endpoint secret.',
  })
  async debugSignature(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: DebugSignatureDto,
  ) {
    return this.delivery.debugSignature(user.tenantId, id, body.signature, body.body);
  }

  /* ─────────────────────── Self-test endpoint ──────────────────── */

  @Post(':id/test')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Synchronously dispatch a fake event so customers can verify their receiver.',
  })
  async test(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: TestEventDto,
  ) {
    return this.delivery.dispatchTestEvent(user.tenantId, id, body.event, body.payload);
  }
}
