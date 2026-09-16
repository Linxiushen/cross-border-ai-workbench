import { Global, Module } from '@nestjs/common';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';
import { MetricsInterceptor } from './metrics.interceptor';
import { SloController } from './slo.controller';
import { SloService } from './slo.service';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [MetricsController, SloController],
  providers: [MetricsService, MetricsInterceptor, SloService, AdminGuard],
  exports: [MetricsService, MetricsInterceptor, SloService],
})
export class MetricsModule {}
