import { describe, expect, it, vi } from 'vitest';
import { AgentService } from './agent.service';
import { ApprovalService } from './runtime/approval.service';

const owner = { tenantId: 'tenant-owner', userId: 'user-owner' };
const conversationId = 'private-parent';

// Apply the Prisma subset used by these reads to a private fixture. A missing
// tenant or user predicate exposes the fixture to the unauthorized caller.
function store(rows: Record<string, any>[]) {
  return { findMany: vi.fn(async ({ where }: { where: Record<string, any> }) => rows.filter((row) =>
    Object.entries(where).every(([key, value]) =>
      value && typeof value === 'object' && 'gt' in value
        ? row[key] > value.gt
        : row[key] === value,
    ),
  )) };
}

const callers = [
  { name: 'owner', ...owner, allowed: true },
  { name: 'another user in the same tenant', tenantId: owner.tenantId, userId: 'other-user', allowed: false },
  { name: 'same user identity in another tenant', tenantId: 'other-tenant', userId: owner.userId, allowed: false },
  { name: 'another user in another tenant', tenantId: 'other-tenant', userId: 'other-user', allowed: false },
];

describe('Conversation auxiliary data privacy', () => {
  it.each(callers)('fork titles are private when read by $name', async (caller) => {
    const conversation = store([
      { id: 'private-fork', ...owner, parentConversationId: conversationId, title: 'Private fork title' },
      { id: 'unrelated-fork', ...owner, parentConversationId: 'other-parent', title: 'Other conversation' },
    ]);
    const service = new AgentService({ conversation } as any, {} as any, {} as any, {} as any, {} as any);
    const result = await service.listForks(caller.tenantId, caller.userId, conversationId);
    expect(result.map((row: any) => row.id)).toEqual(caller.allowed ? ['private-fork'] : []);
  });

  it.each(callers)('pending approval inputs are private when read by $name', async (caller) => {
    const future = new Date(Date.now() + 60_000);
    const toolApprovalRequest = store([
      { id: 'private-approval', ...owner, conversationId, agentRunId: 'private-run', status: 'pending', expiresAt: future, input: { text: 'Private tool input' } },
      { id: 'already-approved', ...owner, conversationId, status: 'approved', expiresAt: future },
      { id: 'expired', ...owner, conversationId, status: 'pending', expiresAt: new Date(0) },
      { id: 'unrelated', ...owner, conversationId: 'other-parent', status: 'pending', expiresAt: future },
    ]);
    const db: any = { toolApprovalRequest,
      $queryRaw: async (query: any) => query.strings.join('').includes('clock_timestamp') ? [{ now: new Date() }] : [{ activeRunId: 'private-run', activeRunLeaseUntil: future }],
      agentRunLease: { findFirst: async () => ({ id: 'private-run' }) },
    };
    db.$transaction = async (operation: any) => operation(db);
    const service = new ApprovalService(db);
    const result = await service.listPendingForConversation(caller.tenantId, caller.userId, conversationId);
    expect(result.map((row: any) => row.id)).toEqual(caller.allowed ? ['private-approval'] : []);
  });
});
