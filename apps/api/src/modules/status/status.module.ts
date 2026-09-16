import { Module } from '@nestjs/common';
import { StatusController } from './status.controller';
import { StatusService } from './status.service';

/**
 * Status page module. Provides:
 *   - a public read endpoint (/status) that the trust page polls
 *   - a 5-minute cron snapshot that keeps a 24h in-memory rolling buffer
 *   - read access to the StatusIncident table
 *
 * Cron is registered via @Cron on the service; ScheduleModule.forRoot() is
 * already imported in AppModule, so nothing extra to wire here.
 */
@Module({
  controllers: [StatusController],
  providers: [StatusService],
  exports: [StatusService],
})
export class StatusModule {}
