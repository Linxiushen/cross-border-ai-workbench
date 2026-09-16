import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { StatusService } from './status.service';

/**
 * Public status page backing endpoint.
 *
 *  - GET /status   current health + 24h uptime + incident list
 *
 * This is intentionally NOT JWT-guarded — the entire purpose of the status
 * page is to be reachable when the rest of the app is broken (so users can
 * verify "yes, it's down for everyone, not just me").
 *
 * Tenant-scoped data is never returned here.
 */
@ApiTags('status')
@Controller('status')
export class StatusController {
  constructor(private readonly status: StatusService) {}

  @Get()
  @ApiOperation({ summary: 'Public status: aggregated health + incidents' })
  get() {
    return this.status.aggregate();
  }
}
