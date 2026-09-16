import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { PrismaService } from '../../../common/prisma.service';
import { AmazonOrdersSyncService } from '../../amazon-sp-api/orders-sync.service';
import { AmazonInventorySyncService } from '../../amazon-sp-api/inventory-sync.service';
import { AmazonReportsService } from '../../amazon-sp-api/reports.service';

/**
 * Amazon SP-API workflow 节点 —— 把已有的 amazon-sp-api 同步服务暴露成可编排节点。
 *
 * 这三个节点类型一直在 WorkflowNodeType union 里声明,但之前没有任何实现:
 * 工作流校验会把它们判为 unknown_type、真跑会抛 "no action registered"。这里补齐。
 *
 * 关键点:
 *   - amazon-sp-api 模块非 @Global,用 ModuleRef 在执行期懒解析对应服务(避免改动模块 imports / 循环依赖,
 *     与 agent/tool-dispatcher 同一套打法)。
 *   - **租户隔离**:底层 sync 服务按 accountId 直接查库、不校验租户;这里在调用前强制校验
 *     account.tenantId === ctx.tenantId,杜绝越权同步别家店铺。
 *   - 这些是有外部副作用的"危险"节点(tool-catalog 已默认不暴露给 agent_loop)。
 */

/** 校验 Amazon 账号存在且属于当前租户 */
async function assertAccountTenant(prisma: PrismaService, accountId: string, tenantId: string): Promise<void> {
  if (!accountId) throw new Error('account_id 必填');
  const acc = await prisma.amazonAccount.findUnique({ where: { id: accountId }, select: { tenantId: true } });
  if (!acc) throw new Error(`Amazon 账号不存在: ${accountId}`);
  if (acc.tenantId !== tenantId) throw new Error('无权访问该 Amazon 账号(租户不匹配)');
}

@Injectable()
export class AmazonSyncOrdersAction implements WorkflowAction {
  type = 'amazon_sync_orders' as const;
  description = '同步指定 Amazon 账号的订单(可选 since 起始时间)';
  avgDurationSec = 15;
  paramsSchema = {
    account_id: { type: 'string', required: true, description: 'AmazonAccount.id' },
    since: { type: 'string', required: false, description: '起始时间 ISO 字符串,默认增量' },
  };
  constructor(private readonly moduleRef: ModuleRef, private readonly prisma: PrismaService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const accountId = String(params.account_id ?? '');
    await assertAccountTenant(this.prisma, accountId, ctx.tenantId);
    const svc = this.moduleRef.get(AmazonOrdersSyncService, { strict: false });
    const since = params.since ? new Date(params.since) : undefined;
    if (since && isNaN(since.getTime())) throw new Error(`since 不是合法时间: ${params.since}`);
    const r = await svc.syncOrdersForAccount(ctx.tenantId, accountId, since);
    return { outputs: { ...r }, summary: `订单同步 +${r.ingested} / 跳过 ${r.skipped} / 错误 ${r.errors}` };
  }
}

@Injectable()
export class AmazonSyncInventoryAction implements WorkflowAction {
  type = 'amazon_sync_inventory' as const;
  description = '同步指定 Amazon 账号的 FBA 库存';
  avgDurationSec = 12;
  paramsSchema = {
    account_id: { type: 'string', required: true, description: 'AmazonAccount.id' },
  };
  constructor(private readonly moduleRef: ModuleRef, private readonly prisma: PrismaService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const accountId = String(params.account_id ?? '');
    await assertAccountTenant(this.prisma, accountId, ctx.tenantId);
    const svc = this.moduleRef.get(AmazonInventorySyncService, { strict: false });
    const r = await svc.syncInventoryForAccount(ctx.tenantId, accountId);
    return { outputs: { ...r }, summary: `库存同步 +${r.ingested} / 更新 ${r.updated} / 错误 ${r.errors}` };
  }
}

@Injectable()
export class AmazonPullReportAction implements WorkflowAction {
  type = 'amazon_pull_report' as const;
  description = '请求拉取 Amazon 报表(GET_MERCHANT_LISTINGS_ALL_DATA / GET_FBA_INVENTORY_AGED_DATA / GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL / GET_SALES_AND_TRAFFIC_REPORT / GET_FLAT_FILE_OPEN_LISTINGS_DATA)';
  avgDurationSec = 20;
  paramsSchema = {
    account_id: { type: 'string', required: true, description: 'AmazonAccount.id' },
    report_type: { type: 'string', required: true, description: 'SP-API 报表类型(见 description 白名单)' },
    start_date: { type: 'string', required: false, description: '起始日期 ISO' },
    end_date: { type: 'string', required: false, description: '结束日期 ISO' },
  };
  constructor(private readonly moduleRef: ModuleRef, private readonly prisma: PrismaService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const accountId = String(params.account_id ?? '');
    await assertAccountTenant(this.prisma, accountId, ctx.tenantId);
    const reportType = String(params.report_type ?? '');
    if (!reportType) throw new Error('report_type 必填');
    const svc = this.moduleRef.get(AmazonReportsService, { strict: false });
    const r = await svc.requestReport({
      accountId,
      reportType,
      startDate: params.start_date ? new Date(params.start_date) : undefined,
      endDate: params.end_date ? new Date(params.end_date) : undefined,
    });
    return { outputs: { reportRowId: r.id, reportId: r.reportId, reportType }, summary: `已请求报表 ${reportType}` };
  }
}
