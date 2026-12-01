import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  TENANT_RETENTION_DATA_TYPES,
  type TenantRetentionDataType,
} from '../retention.constants';

export class UpsertRetentionPolicyDto {
  @IsIn(TENANT_RETENTION_DATA_TYPES)
  dataType!: TenantRetentionDataType;

  @IsInt()
  @Min(MIN_RETENTION_DAYS)
  @Max(MAX_RETENTION_DAYS)
  retentionDays!: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
