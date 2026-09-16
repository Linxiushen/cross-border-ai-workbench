import { Injectable, OnModuleInit } from '@nestjs/common';
import { Registry, Counter, Histogram, Gauge, collectDefaultMetrics } from 'prom-client';

@Injectable()
export class MetricsService implements OnModuleInit {
  readonly registry = new Registry();

  readonly httpRequests = new Counter({
    name: 'neptune_http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'] as const,
  });

  readonly httpDuration = new Histogram({
    name: 'neptune_http_duration_ms',
    help: 'HTTP request duration (ms)',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [10, 50, 100, 250, 500, 1000, 2500, 5000, 10_000],
  });

  readonly toolInvocations = new Counter({
    name: 'neptune_tool_invocations_total',
    help: 'MCP tool invocations',
    labelNames: ['tool', 'status'] as const,
  });

  readonly toolDuration = new Histogram({
    name: 'neptune_tool_duration_ms',
    help: 'MCP tool execution duration (ms)',
    labelNames: ['tool'] as const,
    buckets: [50, 200, 500, 1000, 2500, 5000, 10_000, 30_000],
  });

  readonly creditsCharged = new Counter({
    name: 'neptune_credits_charged_total',
    help: 'Total credits committed (excluding holds reverted)',
    labelNames: ['reason'] as const,
  });

  readonly activeHolds = new Gauge({
    name: 'neptune_credit_holds_active',
    help: 'Currently held credits (across all tenants)',
  });

  onModuleInit() {
    this.registry.registerMetric(this.httpRequests);
    this.registry.registerMetric(this.httpDuration);
    this.registry.registerMetric(this.toolInvocations);
    this.registry.registerMetric(this.toolDuration);
    this.registry.registerMetric(this.creditsCharged);
    this.registry.registerMetric(this.activeHolds);
    collectDefaultMetrics({ register: this.registry, prefix: 'neptune_' });
  }
}
