import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ProfitPulseService } from './profit-pulse.service';
import {
  UpsertCostProfileDto,
  RunRollupDto,
  ListSnapshotsQueryDto,
  ListAnomaliesQueryDto,
  AnomalyIdParamDto,
  ProfitPeriod,
} from './dto/profit-pulse.dto';

/**
 * Routes
 *   POST /profit-pulse/cogs                       —— upsert SKU COGS profile
 *   POST /profit-pulse/rollup/run                 —— run rollup, returns counts
 *   GET  /profit-pulse/skus?period=d              —— paginated snapshot rows
 *   GET  /profit-pulse/skus/:sku?period=d         —— time-series + latest anomaly + narrative
 *   GET  /profit-pulse/anomalies?severity=&since= —— anomaly feed
 *   POST /profit-pulse/anomalies/:id/explain      —— (re)generate LLM narrative
 */
@ApiTags('profit-pulse')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('profit-pulse')
export class ProfitPulseController {
  constructor(private readonly svc: ProfitPulseService) {}

  @Post('cogs')
  @ApiOperation({ summary: 'Upsert SKU COGS profile' })
  async upsertCogs(@CurrentUser() user: AuthUser, @Body() dto: UpsertCostProfileDto) {
    const row = await this.svc.upsertCostProfile(user.tenantId, dto);
    return { profile: row };
  }

  @Post('rollup/run')
  @ApiOperation({ summary: 'Run profit rollup for tenant (d/w/m)' })
  async runRollup(@CurrentUser() user: AuthUser, @Body() dto: RunRollupDto) {
    return this.svc.runRollup(user.tenantId, dto.period, dto.since);
  }

  @Get('skus')
  @ApiOperation({ summary: 'List latest-period SKU profit snapshots' })
  async listSkus(@CurrentUser() user: AuthUser, @Query() q: ListSnapshotsQueryDto) {
    return this.svc.listSnapshots(user.tenantId, q);
  }

  @Get('skus/:sku')
  @ApiOperation({ summary: 'SKU detail: time-series + latest anomaly narrative' })
  async getSku(
    @CurrentUser() user: AuthUser,
    @Param('sku') sku: string,
    @Query('period') period: ProfitPeriod = 'd',
  ) {
    return this.svc.getSkuDetail(user.tenantId, sku, period);
  }

  @Get('anomalies')
  @ApiOperation({ summary: 'Anomaly feed' })
  async listAnomalies(@CurrentUser() user: AuthUser, @Query() q: ListAnomaliesQueryDto) {
    const items = await this.svc.listAnomalies(user.tenantId, q);
    return { items };
  }

  @Post('anomalies/:id/explain')
  @ApiOperation({ summary: 'Regenerate LLM root-cause narrative' })
  async explainAnomaly(@CurrentUser() user: AuthUser, @Param() p: AnomalyIdParamDto) {
    const narrative = await this.svc.explainAnomaly(user.tenantId, p.id);
    return { narrative };
  }
}
