import { BadRequestException } from '@nestjs/common';

const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

/** Decimal IDs must fit PostgreSQL's signed bigint without Number rounding. */
export function positiveBigInt(raw: unknown, field = 'id'): bigint {
  if (typeof raw !== 'string' || raw.length > 19 || !/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${field} must be a positive decimal bigint`);
  const value = BigInt(raw);
  if (value > MAX_PG_BIGINT) throw new BadRequestException(`${field} exceeds the supported range`);
  return value;
}
