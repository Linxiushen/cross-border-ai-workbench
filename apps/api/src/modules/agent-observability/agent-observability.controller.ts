import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { TraceRecorderService } from './trace-recorder.service';
import { ListTracesQueryDto, CostSeriesQueryDto } from './dto/agent-observability.dto';

@ApiTags('agent-observability')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('agent/traces')
export class AgentObservabilityController {
  constructor(private readonly recorder: TraceRecorderService) {}

  /** 本租户最近活跃的 conversation 列表（按最近一次 run 排序） */
  @Get('conversations')
  conversations(@CurrentUser() user: AuthUser) {
    return this.recorder.listConversations(user.tenantId);
  }

  /** 最近 N 天 cost / token / run 趋势 */
  @Get('cost-series')
  costSeries(@CurrentUser() user: AuthUser, @Query() q: CostSeriesQueryDto) {
    return this.recorder.costSeries(user.tenantId, q.days ?? 7);
  }

  /** 按 model 聚合 */
  @Get('cost-by-model')
  costByModel(@CurrentUser() user: AuthUser, @Query() q: CostSeriesQueryDto) {
    return this.recorder.costByModel(user.tenantId, q.days ?? 7);
  }

  /** 按 tool 聚合 */
  @Get('cost-by-tool')
  costByTool(@CurrentUser() user: AuthUser, @Query() q: CostSeriesQueryDto) {
    return this.recorder.costByTool(user.tenantId, q.days ?? 7);
  }

  /** 延迟 percentile */
  @Get('latency-percentiles')
  latencyPercentiles(@CurrentUser() user: AuthUser, @Query() q: CostSeriesQueryDto) {
    return this.recorder.latencyPercentiles(user.tenantId, q.days ?? 7);
  }

  /** Top-20 最贵 span */
  @Get('top-spans')
  topSpans(@CurrentUser() user: AuthUser, @Query() q: CostSeriesQueryDto) {
    return this.recorder.topSpans(user.tenantId, q.days ?? 7, 20);
  }

  /** 列出 run trace；支持按 conversationId / status 过滤 */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: ListTracesQueryDto) {
    return this.recorder.listRuns({
      tenantId: user.tenantId,
      conversationId: q.conversationId,
      status: q.status,
      limit: q.limit,
    });
  }

  /** 单个 run 的详情 + 所有 span */
  @Get(':id')
  detail(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.recorder.getRun(user.tenantId, id);
  }
}
