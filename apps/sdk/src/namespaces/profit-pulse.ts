/**
 * ProfitPulse namespace — COGS profiles / rollups / anomalies.
 *
 * Backend controller `profit-pulse` (global prefix `/api/v1`).
 */
export type ProfitPeriod = 'd' | 'w' | 'm';
export type ProfitDimension = 'margin' | 'fees' | 'adSpend' | 'refunds';
export type AnomalySeverity = 'low' | 'med' | 'high';

export interface UpsertCogsInput {
  sku: string;
  unitCogsCents: number;
  inboundCostCents?: number;
  packagingCostCents?: number;
  otherCostCents?: number;
  effectiveFrom?: string;
}

export interface CostProfile {
  id: string;
  tenantId: string;
  sku: string;
  unitCogsCents: number;
  inboundCostCents: number;
  packagingCostCents: number;
  otherCostCents: number;
  effectiveFrom: string;
  createdAt: string;
}

export interface RunRollupInput {
  period: ProfitPeriod;
  since?: string;
}

export interface RollupResult {
  period: ProfitPeriod;
  rowsScanned: number;
  rowsWritten: number;
  anomaliesCreated: number;
}

export interface ProfitSnapshot {
  id: string;
  tenantId: string;
  sku: string;
  period: ProfitPeriod;
  periodStart: string;
  revenueCents: number;
  cogsCents: number;
  feesCents: number;
  adSpendCents: number;
  refundsCents: number;
  netProfitCents: number;
  marginPct: number;
  unitsSold: number;
}

export interface ListSnapshotsQuery {
  period: ProfitPeriod;
  sort?: 'marginPct' | 'netProfitCents' | 'revenueCents' | 'adSpendCents' | 'unitsSold';
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface SkuDetail {
  sku: string;
  period: ProfitPeriod;
  series: ProfitSnapshot[];
  latestAnomaly?: ProfitAnomaly | null;
  narrative?: string | null;
}

export interface ProfitAnomaly {
  id: string;
  tenantId: string;
  sku: string;
  dimension: ProfitDimension;
  severity: AnomalySeverity;
  detectedAt: string;
  deltaPct: number;
  baselineValue: number;
  currentValue: number;
  narrative?: string | null;
}

export interface ListAnomaliesQuery {
  severity?: AnomalySeverity;
  since?: string;
}

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export class ProfitPulseNamespace {
  constructor(private readonly request: RequestFn) {}

  upsertCogs(input: UpsertCogsInput) {
    return this.request<{ profile: CostProfile }>('/profit-pulse/cogs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  runRollup(input: RunRollupInput) {
    return this.request<RollupResult>('/profit-pulse/rollup/run', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listSkus(query: ListSnapshotsQuery) {
    const qs = new URLSearchParams();
    qs.set('period', query.period);
    if (query.sort) qs.set('sort', query.sort);
    if (query.dir) qs.set('dir', query.dir);
    if (query.page != null) qs.set('page', String(query.page));
    if (query.pageSize != null) qs.set('pageSize', String(query.pageSize));
    return this.request<{ items: ProfitSnapshot[]; page: number; pageSize: number; total: number }>(
      `/profit-pulse/skus?${qs}`,
    );
  }

  getSku(sku: string, period: ProfitPeriod = 'd') {
    const qs = new URLSearchParams({ period });
    return this.request<SkuDetail>(
      `/profit-pulse/skus/${encodeURIComponent(sku)}?${qs}`,
    );
  }

  listAnomalies(query: ListAnomaliesQuery = {}) {
    const qs = new URLSearchParams();
    if (query.severity) qs.set('severity', query.severity);
    if (query.since) qs.set('since', query.since);
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request<{ items: ProfitAnomaly[] }>(`/profit-pulse/anomalies${suffix}`);
  }

  explainAnomaly(id: string) {
    return this.request<{ narrative: string }>(
      `/profit-pulse/anomalies/${encodeURIComponent(id)}/explain`,
      { method: 'POST' },
    );
  }
}
