import { request } from './api';

export type AgentApprovalDecision = 'approved' | 'rejected';
export type AgentApprovalStatus = 'pending' | AgentApprovalDecision | 'expired' | 'cancelled';

export interface AgentPendingApproval {
  id: string;
  toolName: string;
  toolUseId: string;
  input: unknown;
  expiresAt: string;
  reason?: string | null;
  status: 'pending';
  conversationId?: string;
}

export const agentApprovalsApi = {
  pending: (conversationId: string, signal?: AbortSignal) => request<AgentPendingApproval[]>(
    `/agent/conversations/${encodeURIComponent(conversationId)}/approvals`, { signal },
  ),
  decide: (approvalId: string, decision: AgentApprovalDecision, signal?: AbortSignal) => request<{ status: AgentApprovalDecision }>(
    `/agent/approvals/${encodeURIComponent(approvalId)}/${decision === 'approved' ? 'approve' : 'reject'}`,
    { method: 'POST', body: JSON.stringify({}), signal },
  ),
};
