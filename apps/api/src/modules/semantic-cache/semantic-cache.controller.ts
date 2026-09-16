import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SemanticCacheService, CacheGetOptions } from './semantic-cache.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('semantic-cache')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('semantic-cache')
export class SemanticCacheController {
  constructor(private readonly cache: SemanticCacheService) {}

  /** 缓存命中率 / 省下的 token & USD 等 ROI 指标 */
  @Get('stats')
  stats() {
    return this.cache.getStats();
  }

  /** 探针：查某 query 当前是否命中（不写入） */
  @Post('probe')
  probe(
    @CurrentUser() user: AuthUser,
    @Body() body: { query: string; purpose: string; model?: string; threshold?: number },
  ) {
    const opts: CacheGetOptions = {
      tenantId: user.tenantId,
      purpose: body.purpose,
      model: body.model,
      threshold: body.threshold,
    };
    return this.cache.get(body.query, opts);
  }

  /** 手动写入一条缓存（预热常见 query 用） */
  @Post('warm')
  async warm(
    @CurrentUser() user: AuthUser,
    @Body() body: { query: string; response: string; purpose: string; model?: string; ttlMs?: number },
  ) {
    await this.cache.set(body.query, body.response, {
      tenantId: user.tenantId,
      purpose: body.purpose,
      model: body.model,
      ttlMs: body.ttlMs,
    });
    return { ok: true };
  }

  /** 失效某用途的全部缓存 */
  @Post('invalidate')
  invalidate(@CurrentUser() user: AuthUser, @Body() body: { purpose: string; model?: string }) {
    this.cache.invalidateNamespace({ tenantId: user.tenantId, purpose: body.purpose, model: body.model });
    return { ok: true };
  }
}
