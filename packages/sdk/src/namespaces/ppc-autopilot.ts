/**
 * PpcAutopilot namespace — Goals / Decisions / Negative-term harvester.
 *
 * Backend controller `v1/ppc/autopilot`. Full path with global prefix is
 * `/api/v1/v1/ppc/autopilot/...`; parent SDK prepends `/api/v1` so we use
 * `/v1/ppc/autopilot/...` here.
 */
export type PpcObjective = 'acos' | 'tos' | 'sales';
export type DecisionStatus = 'pending' | 'approved' | 'applied' | 'rejected';

export interface PpcGuardrails {
  /** Max bid change per tick, 0..1 (e.g. 0.2 = ±20%). */
  maxBidChangePct?: number;
  /** Daily cap in cents. */
  maxDailyBudgetCents?: number;
  /** Risky actions need human approval. */
  requireApprovalForRisky?: boolean;
}

export interface CreateGoalInput {
  campaignId: string;
  objective: PpcObjective;
  /** acos -> percentage (e.g. 25), tos -> rank slot, sales -> USD. */
  target: number;
  guardrails?: PpcGuardrails;
}

export interface PpcGoal {
  id: string;
  tenantId: string;
  campaignId: string;
  objective: PpcObjective;
  target: number;
  guardrails: PpcGuardrails | null;
  currentMetric?: number | null;
  createdAt: string;
}

export interface PpcDecision {
  id: string;
  goalId: string;
  status: DecisionStatus;
  action: string;
  payload: Record<string, unknown>;
  reason?: string;
  appliedAt?: string | null;
  createdAt: string;
}

export interface ListDecisionsQuery {
  goalId?: string;
  status?: DecisionStatus;
  limit?: number;
  offset?: number;
}

export interface RunGoalResult {
  decisionsCreated: number;
  decisionsApplied: number;
  decisionsPending: number;
  decisions: PpcDecision[];
}

export interface NegativeTermProposal {
  searchTerm: string;
  matchType: 'exact' | 'phrase';
  rationale: string;
  estWastedCents?: number;
}

export interface HarvestNegativesResult {
  campaignId: string;
  lookbackDays: number;
  proposals: NegativeTermProposal[];
}

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export class PpcAutopilotNamespace {
  constructor(private readonly request: RequestFn) {}

  // ─── Goals ───

  createGoal(input: CreateGoalInput) {
    return this.request<PpcGoal>('/v1/ppc/autopilot/goals', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listGoals() {
    return this.request<PpcGoal[]>('/v1/ppc/autopilot/goals');
  }

  /** Manually trigger a tick for a goal (same path as the cron workflow). */
  runGoal(goalId: string) {
    return this.request<RunGoalResult>(
      `/v1/ppc/autopilot/goals/${encodeURIComponent(goalId)}/run`,
      { method: 'POST' },
    );
  }

  // ─── Decisions ───

  listDecisions(query: ListDecisionsQuery = {}) {
    const qs = new URLSearchParams();
    if (query.goalId) qs.set('goalId', query.goalId);
    if (query.status) qs.set('status', query.status);
    if (query.limit != null) qs.set('limit', String(query.limit));
    if (query.offset != null) qs.set('offset', String(query.offset));
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request<PpcDecision[]>(`/v1/ppc/autopilot/decisions${suffix}`);
  }

  approveDecision(id: string) {
    return this.request<{ id: string; appliedAt: string }>(
      `/v1/ppc/autopilot/decisions/${encodeURIComponent(id)}/approve`,
      { method: 'POST' },
    );
  }

  rejectDecision(id: string) {
    return this.request<{ id: string; status: 'rejected' }>(
      `/v1/ppc/autopilot/decisions/${encodeURIComponent(id)}/reject`,
      { method: 'POST' },
    );
  }

  // ─── Negative-term harvester ───

  harvestNegatives(campaignId: string, lookbackDays: number) {
    return this.request<HarvestNegativesResult>('/v1/ppc/autopilot/negatives/harvest', {
      method: 'POST',
      body: JSON.stringify({ campaignId, lookbackDays }),
    });
  }
}
