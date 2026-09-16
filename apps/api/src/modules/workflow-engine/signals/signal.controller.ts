import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../../common/current-user.decorator';
import { WorkflowSignalBus } from './signal-bus.service';

/**
 * Signal controller (Stream A).
 *
 *   POST /workflow-engine/runs/:runId/cancel    — graceful cancel
 *   POST /workflow-engine/runs/:runId/pause     — pause at next layer boundary
 *   POST /workflow-engine/runs/:runId/resume    — wake a paused run
 *   POST /workflow-engine/runs/:runId/signal    — deliver a generic event (resumes wait_event nodes by tokenKey)
 *   GET  /workflow-engine/runs/:runId/signals   — audit trail
 *   POST /workflow-engine/signals/event         — fan-out an event to all tenant runs waiting on `eventKey`
 *
 * All endpoints are tenant-scoped via SignalBus (it 404s on mismatch).
 *
 * Route ordering:
 *   `/runs/:runId/...` lives under `/workflow-engine`. The sibling
 *   ReplayController also nests under `/runs/:id/...` — Nest matches on
 *   exact path+method, so cancel/pause/resume don't shadow replay/rerun.
 */
@ApiTags('workflow-engine-signals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine')
export class WorkflowSignalController {
  constructor(private readonly bus: WorkflowSignalBus) {}

  @Post('runs/:runId/cancel')
  @ApiOperation({ summary: 'Cancel a running workflow at the next layer boundary' })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('runId') runId: string,
    @Body() body: { reason?: string } = {},
  ) {
    return this.bus.cancel(user.tenantId, runId, user.userId, body.reason);
  }

  @Post('runs/:runId/pause')
  pause(@CurrentUser() user: AuthUser, @Param('runId') runId: string) {
    return this.bus.pause(user.tenantId, runId, user.userId);
  }

  @Post('runs/:runId/resume')
  resume(@CurrentUser() user: AuthUser, @Param('runId') runId: string) {
    return this.bus.resume(user.tenantId, runId, user.userId);
  }

  @Post('runs/:runId/signal')
  @ApiOperation({ summary: 'Deliver an event signal to this run (resolves wait_event tokens)' })
  signal(
    @CurrentUser() user: AuthUser,
    @Param('runId') runId: string,
    @Body() body: { eventKey: string; payload?: any },
  ) {
    return this.bus.emit(user.tenantId, runId, 'event', body.eventKey, body.payload ?? null, user.userId);
  }

  @Get('runs/:runId/signals')
  list(@CurrentUser() user: AuthUser, @Param('runId') runId: string) {
    return this.bus.listSignals(user.tenantId, runId);
  }

  @Post('signals/event')
  @ApiOperation({ summary: 'Fan-out an event by key across the tenant (every run waiting on this key wakes up)' })
  fanout(
    @CurrentUser() user: AuthUser,
    @Body() body: { eventKey: string; payload?: any },
  ) {
    return this.bus.event(user.tenantId, body.eventKey, body.payload ?? null, user.userId);
  }
}
