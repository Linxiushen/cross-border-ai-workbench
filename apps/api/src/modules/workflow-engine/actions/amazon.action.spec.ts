import { describe, it, expect } from 'vitest';
import { AmazonSyncOrdersAction, AmazonSyncInventoryAction, AmazonPullReportAction } from './amazon.action';
import { ActionContext } from '../types';

const ctx: ActionContext = { tenantId: 't1', userId: 'u', runId: 'r', nodeId: 'n', upstream: {}, runInputs: {} };

/** 假 PrismaService:amazonAccount.findUnique 返回给定 tenantId(null = 不存在) */
function fakePrisma(tenantId: string | null) {
  return { amazonAccount: { findUnique: async () => (tenantId === null ? null : { tenantId }) } } as any;
}
/** 假 ModuleRef:get() 总返回给定 service */
function fakeModuleRef(service: any) {
  return { get: () => service } as any;
}

describe('AmazonSyncOrdersAction', () => {
  it('syncs when account belongs to tenant', async () => {
    const svc = { syncOrdersForAccount: async (id: string) => ({ ingested: 3, skipped: 1, errors: 0, id }) };
    const a = new AmazonSyncOrdersAction(fakeModuleRef(svc), fakePrisma('t1'));
    const r = await a.execute({ account_id: 'acc1' }, ctx);
    expect(r.outputs.ingested).toBe(3);
    expect(r.summary).toContain('+3');
  });
  it('rejects cross-tenant account', async () => {
    const a = new AmazonSyncOrdersAction(fakeModuleRef({}), fakePrisma('OTHER'));
    await expect(a.execute({ account_id: 'acc1' }, ctx)).rejects.toThrow('租户不匹配');
  });
  it('rejects missing account', async () => {
    const a = new AmazonSyncOrdersAction(fakeModuleRef({}), fakePrisma(null));
    await expect(a.execute({ account_id: 'gone' }, ctx)).rejects.toThrow('不存在');
  });
  it('requires account_id', async () => {
    const a = new AmazonSyncOrdersAction(fakeModuleRef({}), fakePrisma('t1'));
    await expect(a.execute({}, ctx)).rejects.toThrow('account_id');
  });
  it('rejects invalid since', async () => {
    const svc = { syncOrdersForAccount: async () => ({ ingested: 0, skipped: 0, errors: 0 }) };
    const a = new AmazonSyncOrdersAction(fakeModuleRef(svc), fakePrisma('t1'));
    await expect(a.execute({ account_id: 'acc1', since: 'not-a-date' }, ctx)).rejects.toThrow('since');
  });
  it('passes since through as Date', async () => {
    let received: any;
    const svc = { syncOrdersForAccount: async (_tenant: string, _id: string, since?: Date) => { received = since; return { ingested: 0, skipped: 0, errors: 0 }; } };
    const a = new AmazonSyncOrdersAction(fakeModuleRef(svc), fakePrisma('t1'));
    await a.execute({ account_id: 'acc1', since: '2026-01-01T00:00:00Z' }, ctx);
    expect(received instanceof Date).toBe(true);
  });
});

describe('AmazonSyncInventoryAction', () => {
  it('syncs inventory for own account', async () => {
    const svc = { syncInventoryForAccount: async () => ({ ingested: 5, updated: 2, errors: 0 }) };
    const a = new AmazonSyncInventoryAction(fakeModuleRef(svc), fakePrisma('t1'));
    const r = await a.execute({ account_id: 'acc1' }, ctx);
    expect(r.outputs.updated).toBe(2);
  });
  it('rejects cross-tenant', async () => {
    const a = new AmazonSyncInventoryAction(fakeModuleRef({}), fakePrisma('OTHER'));
    await expect(a.execute({ account_id: 'acc1' }, ctx)).rejects.toThrow('租户');
  });
});

describe('AmazonPullReportAction', () => {
  it('requests a report and returns ids', async () => {
    const svc = { requestReport: async (i: any) => ({ id: 'row1', reportId: 'RPT123', _t: i.reportType }) };
    const a = new AmazonPullReportAction(fakeModuleRef(svc), fakePrisma('t1'));
    const r = await a.execute({ account_id: 'acc1', report_type: 'GET_SALES_AND_TRAFFIC_REPORT' }, ctx);
    expect(r.outputs.reportRowId).toBe('row1');
    expect(r.outputs.reportId).toBe('RPT123');
    expect(r.outputs.reportType).toBe('GET_SALES_AND_TRAFFIC_REPORT');
  });
  it('requires report_type', async () => {
    const a = new AmazonPullReportAction(fakeModuleRef({}), fakePrisma('t1'));
    await expect(a.execute({ account_id: 'acc1' }, ctx)).rejects.toThrow('report_type');
  });
  it('rejects cross-tenant before calling service', async () => {
    const svc = { requestReport: async () => { throw new Error('should not be called'); } };
    const a = new AmazonPullReportAction(fakeModuleRef(svc), fakePrisma('OTHER'));
    await expect(a.execute({ account_id: 'acc1', report_type: 'X' }, ctx)).rejects.toThrow('租户');
  });
});
