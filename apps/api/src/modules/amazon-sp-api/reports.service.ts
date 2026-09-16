import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { SpApiClient } from './sp-api-client.service';

const REPORTS_API = '/reports/2021-06-30/reports';
const DOCUMENTS_API = '/reports/2021-06-30/documents';

/** SP-API Reports 模式: 用户请求一个 report → Amazon 异步生成 → 轮询直到 done → 下载 documentUrl
 *  生产中典型用法:
 *  - GET_MERCHANT_LISTINGS_ALL_DATA: 全店 SKU 列表
 *  - GET_FBA_INVENTORY_AGED_DATA: 长期滞销库存
 *  - GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL: 7 天发货
 *  - GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT: 搜索词排名（品牌注册账号）
 */
const SUPPORTED_REPORT_TYPES = [
  'GET_MERCHANT_LISTINGS_ALL_DATA',
  'GET_FBA_INVENTORY_AGED_DATA',
  'GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL',
  'GET_SALES_AND_TRAFFIC_REPORT',
  'GET_FLAT_FILE_OPEN_LISTINGS_DATA',
];

@Injectable()
export class AmazonReportsService {
  private readonly logger = new Logger(AmazonReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: SpApiClient,
  ) {}

  async requestReport(input: {
    accountId: string;
    reportType: string;
    startDate?: Date;
    endDate?: Date;
  }) {
    if (!SUPPORTED_REPORT_TYPES.includes(input.reportType)) {
      throw new BadRequestException(`unsupported report type: ${input.reportType}`);
    }
    const account = await this.prisma.amazonAccount.findUnique({ where: { id: input.accountId } });
    if (!account) throw new BadRequestException('account not found');

    const creds = {
      refreshToken: account.refreshToken,
      clientId: account.lwaClientId ?? '',
      clientSecret: process.env.LWA_CLIENT_SECRET ?? '',
      region: account.region as 'NA' | 'EU' | 'FE',
    };

    // 提交 report
    const resp: any = await this.client.call(creds, {
      method: 'POST',
      path: REPORTS_API,
      body: {
        reportType: input.reportType,
        marketplaceIds: [account.marketplaceId],
        ...(input.startDate ? { dataStartTime: input.startDate.toISOString() } : {}),
        ...(input.endDate ? { dataEndTime: input.endDate.toISOString() } : {}),
      },
    });

    const reportId = resp.reportId;
    const row = await this.prisma.amazonReport.create({
      data: {
        accountId: input.accountId,
        reportType: input.reportType,
        reportId,
        status: 'requested',
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        marketplaceId: account.marketplaceId,
      },
    });
    return { id: row.id, reportId };
  }

  /** Poll status —— 真生产用 cron 扫所有 status in (requested,processing) 的 report */
  async pollStatus(reportRowId: string) {
    const row = await this.prisma.amazonReport.findUnique({ where: { id: reportRowId } });
    if (!row) throw new BadRequestException('report not found');
    if (!row.reportId) throw new BadRequestException('report has no Amazon reportId');
    if (row.status === 'done' || row.status === 'failed' || row.status === 'expired') return row;

    const account = await this.prisma.amazonAccount.findUnique({ where: { id: row.accountId } });
    if (!account) throw new BadRequestException('account not found');

    const creds = {
      refreshToken: account.refreshToken,
      clientId: account.lwaClientId ?? '',
      clientSecret: process.env.LWA_CLIENT_SECRET ?? '',
      region: account.region as 'NA' | 'EU' | 'FE',
    };

    const resp: any = await this.client.call(creds, {
      method: 'GET',
      path: `${REPORTS_API}/${row.reportId}`,
    });

    const status = resp.processingStatus;
    let newStatus: 'requested' | 'processing' | 'done' | 'failed' | 'expired' = row.status;
    let documentId = row.documentId;
    let downloadUrl = row.downloadUrl;
    let completedAt = row.completedAt;
    let errorMessage = row.errorMessage;

    if (status === 'IN_PROGRESS' || status === 'IN_QUEUE') {
      newStatus = 'processing';
    } else if (status === 'DONE') {
      newStatus = 'done';
      documentId = resp.reportDocumentId;
      completedAt = new Date();
      // 拉 documentId 拿真正下载 URL
      if (documentId) {
        try {
          const doc: any = await this.client.call(creds, {
            method: 'GET',
            path: `${DOCUMENTS_API}/${documentId}`,
          });
          downloadUrl = doc.url ?? null;
        } catch (e: any) {
          this.logger.warn(`document fetch failed: ${e.message}`);
        }
      }
    } else if (status === 'CANCELLED' || status === 'FATAL') {
      newStatus = 'failed';
      errorMessage = `Amazon status: ${status}`;
    }

    await this.prisma.amazonReport.update({
      where: { id: reportRowId },
      data: { status: newStatus as any, documentId, downloadUrl, completedAt, errorMessage },
    });
    return this.prisma.amazonReport.findUnique({ where: { id: reportRowId } });
  }

  async list(accountId: string) {
    return this.prisma.amazonReport.findMany({
      where: { accountId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }
}
