import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { SkuOpsSnapshotService } from './sku-ops-snapshot.service';

/**
 * 运营闭环数据接口：拉一个 ASIN/SKU 的规范化经营快照(真实订单/库存/成本/评论汇聚)。
 * GET /api/v1/ops/sku/:id/snapshot   (id = ASIN 或 SKU)
 */
@ApiTags('ops')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('ops')
export class OpsSnapshotController {
  constructor(private readonly svc: SkuOpsSnapshotService) {}

  @Get('sku/:id/snapshot')
  @ApiOperation({ summary: 'Assemble a per-ASIN/SKU operating snapshot from real store data' })
  snapshot(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query() q: any) {
    const n = (v: any) => (v != null && Number.isFinite(Number(v)) ? Number(v) : undefined);
    return this.svc.assemble(user.tenantId, id, {
      leadTimeDays: n(q?.leadTimeDays),
      safetyDays: n(q?.safetyDays),
      targetAcosPct: n(q?.targetAcosPct),
    });
  }
}
