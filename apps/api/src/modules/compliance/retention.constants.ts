export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 3650;

export const TENANT_RETENTION_DATA_TYPES = [
  'email_sends',
  'notifications',
  'workflow_runs',
  'ingestion_jobs',
] as const;

export const SYSTEM_ONLY_RETENTION_DATA_TYPES = [
  'access_logs',
  'model_usage',
  'alert_logs',
  'tool_cache',
] as const;

export const RETENTION_DATA_TYPES = [
  ...TENANT_RETENTION_DATA_TYPES,
  ...SYSTEM_ONLY_RETENTION_DATA_TYPES,
] as const;

export type TenantRetentionDataType = (typeof TENANT_RETENTION_DATA_TYPES)[number];
export type RetentionDataType = (typeof RETENTION_DATA_TYPES)[number];
