import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

export interface AuditEntry {
  tenantId?: string | null;
  userId?: string | null;
  action: string;
  resource?: string;
  resourceId?: string;
  status: number;
  ip?: string;
  userAgent?: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(entry: AuditEntry) {
    try {
      await this.prisma.auditLog.create({
        data: {
          tenantId: entry.tenantId ?? null,
          userId: entry.userId ?? null,
          action: entry.action,
          resource: entry.resource,
          resourceId: entry.resourceId,
          status: entry.status,
          ip: entry.ip,
          userAgent: entry.userAgent,
          traceId: entry.traceId,
          metadata: entry.metadata as any,
        },
      });
    } catch (e: any) {
      this.logger.warn(`Audit log failed: ${e.message}`);
    }
  }

  async list(tenantId: string, opts: { action?: string; limit?: number; cursor?: bigint } = {}) {
    return this.prisma.auditLog.findMany({
      where: {
        tenantId,
        ...(opts.action ? { action: opts.action } : {}),
        ...(opts.cursor ? { id: { lt: opts.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: opts.limit ?? 50,
    });
  }
}
