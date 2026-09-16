import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * 动态分群引擎 —— filter JSON → Prisma where 子句.
 *
 * filter 结构:
 *   {
 *     all: [ {field, op, value}, ... ],   // AND
 *     any: [ {field, op, value}, ... ]    // OR
 *   }
 *
 * field 可以是:
 *   - 顶层列: email / subscribed / bounced / source
 *   - tags（特殊：op=includes/excludes）
 *   - attributes.<key>（JSON 字段，op 比较）
 *
 * op: eq / neq / contains / gt / lt / gte / lte / includes / excludes / exists
 */
@Injectable()
export class SegmentService {
  private readonly logger = new Logger(SegmentService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** filter → Prisma where（仅 EmailContact 顶层 + tags；attributes 走内存二次过滤）*/
  buildWhere(tenantId: string, filter: any): { where: any; postFilter: ((c: any) => boolean) | null } {
    const where: any = { tenantId, subscribed: true, bounced: false };
    const attrConds: Array<{ key: string; op: string; value: any }> = [];

    const apply = (conds: any[], mode: 'AND' | 'OR') => {
      const built: any[] = [];
      for (const c of conds ?? []) {
        if (!c?.field) continue;
        if (c.field === 'tags') {
          if (c.op === 'includes') built.push({ tags: { has: c.value } });
          else if (c.op === 'excludes') built.push({ NOT: { tags: { has: c.value } } });
          continue;
        }
        if (c.field.startsWith('attributes.')) {
          attrConds.push({ key: c.field.slice('attributes.'.length), op: c.op, value: c.value });
          continue;
        }
        // 顶层列
        built.push(topLevelCond(c.field, c.op, c.value));
      }
      if (built.length === 0) return;
      if (mode === 'AND') where.AND = built;
      else where.OR = built;
    };

    if (filter?.all) apply(filter.all, 'AND');
    if (filter?.any) apply(filter.any, 'OR');

    const postFilter = attrConds.length
      ? (c: any) => attrConds.every((ac) => matchAttr(c.attributes?.[ac.key], ac.op, ac.value))
      : null;

    return { where, postFilter };
  }

  async resolveContacts(tenantId: string, filter: any, limit = 10000): Promise<Array<{ id: string; email: string; firstName: string | null; attributes: any }>> {
    const { where, postFilter } = this.buildWhere(tenantId, filter);
    let contacts = await this.prisma.emailContact.findMany({
      where,
      select: { id: true, email: true, firstName: true, attributes: true },
      take: limit,
    });
    if (postFilter) contacts = contacts.filter(postFilter);
    return contacts as any;
  }

  async countSegment(tenantId: string, segmentId: string): Promise<number> {
    const seg = await this.prisma.emailSegment.findUnique({ where: { id: segmentId } });
    if (!seg || seg.tenantId !== tenantId) return 0;
    const contacts = await this.resolveContacts(tenantId, seg.filter);
    const count = contacts.length;
    await this.prisma.emailSegment.update({
      where: { id: segmentId },
      data: { cachedCount: count, cachedAt: new Date() },
    });
    return count;
  }
}

function topLevelCond(field: string, op: string, value: any): any {
  switch (op) {
    case 'eq': return { [field]: value };
    case 'neq': return { NOT: { [field]: value } };
    case 'contains': return { [field]: { contains: value, mode: 'insensitive' } };
    case 'exists': return { NOT: { [field]: null } };
    default: return { [field]: value };
  }
}

function matchAttr(actual: any, op: string, expected: any): boolean {
  switch (op) {
    case 'eq': return actual === expected;
    case 'neq': return actual !== expected;
    case 'contains': return String(actual ?? '').toLowerCase().includes(String(expected).toLowerCase());
    case 'gt': return Number(actual) > Number(expected);
    case 'lt': return Number(actual) < Number(expected);
    case 'gte': return Number(actual) >= Number(expected);
    case 'lte': return Number(actual) <= Number(expected);
    case 'exists': return actual != null;
    default: return false;
  }
}
