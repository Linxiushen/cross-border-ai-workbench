import type { PrismaService } from '../../common/prisma.service';
import type { BillingService } from '../../modules/billing/billing.service';
import type { MCPToolContext } from '../mcp.types';

/** A completed media job can precede credit settlement. Report only durable
 * consume entries; an estimate is never a successful charge receipt. */
export async function imageJobBilling(prisma: PrismaService, billing: BillingService, ctx: MCPToolContext, jobId: string, estimatedCredits: number) {
  let creditsCharged: number | undefined;
  try {
    const ledger = await prisma.creditLedgerEntry.aggregate({ where: { tenantId: ctx.tenantId, refType: 'image_job', refId: jobId, reason: 'consume' }, _sum: { delta: true }, _count: { id: true } });
    if (ledger._count.id > 0 && ledger._sum.delta !== null && ledger._sum.delta <= 0) creditsCharged = -ledger._sum.delta;
  } catch { /* Keep actual outputs available while billing awaits reconciliation. */ }
  if (creditsCharged !== undefined && creditsCharged > 0 && ctx.emit) {
    const balance = await billing.getBalance(ctx.tenantId).catch(() => undefined);
    if (balance !== undefined) ctx.emit({ type: 'credit_used', amount: creditsCharged, balance });
  }
  return { creditsCharged, output: { estimated_credits: estimatedCredits, credits_charged: creditsCharged ?? null, billing_status: creditsCharged !== undefined ? 'settled' : 'pending_reconciliation' } };
}
