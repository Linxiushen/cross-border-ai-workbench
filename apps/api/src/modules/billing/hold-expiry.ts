import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';

/** A TTL is not proof that a supplier rejected a paid generation. Keep the
 * reservation until accepted/uncertain jobs are reconciled, including jobs
 * whose hold linkage was interrupted between createHold and imageJob.update. */
export function expireSafeCreditHolds(prisma: PrismaService, tenantId?: string): Promise<number> {
  const tenantFilter = tenantId ? Prisma.sql`AND h.tenant_id = ${tenantId}::uuid` : Prisma.empty;
  return prisma.$executeRaw`
    UPDATE credit_holds AS h
    SET status = 'expired', updated_at = NOW()
    WHERE h.status = 'held' AND h.expires_at < NOW()
      ${tenantFilter}
      AND NOT EXISTS (
        SELECT 1 FROM image_jobs AS j
        WHERE j.tenant_id = h.tenant_id
          AND (j.credit_hold_id = h.id OR (h.ref_type = 'image_job' AND j.id = h.ref_id))
          AND (
            j.status IN ('queued', 'running', 'done')
            OR j.submission_state IN ('submitting', 'accepted', 'delivered', 'unknown')
            OR j.error_code IN ('IMAGE_SUBMISSION_UNKNOWN', 'IMAGE_RECOVERY_REQUIRED', 'BILLING_RECONCILIATION_REQUIRED', 'DELIVERY_RECONCILIATION_REQUIRED')
            OR cardinality(j.output_asset_ids) > 0
            OR (j.provider_task_id IS NOT NULL AND COALESCE(j.error_code, '') <> 'PROVIDER_TASK_FAILED')
          )
      )
  `;
}
