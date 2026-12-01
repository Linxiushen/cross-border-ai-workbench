import { BadGatewayException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { WorkstationProjectsService } from '../workstation-projects/workstation-projects.service';

/** Adapter for a deployment-owned published application route, NOT a Miaoda platform API. */
@Injectable()
export class MiaodaBridgeService {
  constructor(private readonly prisma: PrismaService, private readonly http: GatewayHttpService, private readonly projects: WorkstationProjectsService) {}

  status(tenantId: string, userId: string) {
    const configured = !!(process.env.MIAODA_APP_ENDPOINT?.trim() && process.env.MIAODA_APP_API_KEY?.trim() && process.env.MIAODA_ALLOWED_TENANT_ID && process.env.MIAODA_ALLOWED_USER_ID);
    const available = configured && tenantId === process.env.MIAODA_ALLOWED_TENANT_ID && userId === process.env.MIAODA_ALLOWED_USER_ID;
    return { configured: available, available, message: available ? '已配置发布应用的 HTTP 桥接；提交后返回 JSON 产物供审核' : '妙搭发布应用接口尚未为当前账户配置' };
  }

  async run(tenantId: string, userId: string, taskId: string, expectedVersion: number) {
    const task = await this.projects.assertTaskAccess(tenantId, userId, taskId);
    if (!this.status(tenantId, userId).available) throw new ServiceUnavailableException('妙搭发布应用接口尚未为当前账户配置');
    const endpoint = this.http.validateUrl(process.env.MIAODA_APP_ENDPOINT!.trim());
    if (endpoint.protocol !== 'https:') throw new ServiceUnavailableException('妙搭应用桥接仅允许 HTTPS');
    if (task.version !== expectedVersion || !['ready', 'review'].includes(task.status)) throw new ConflictException('请刷新任务并确认方案；当前状态不能提交到妙搭');
    const runToken = randomUUID();
    const snapshot = { name: task.project.name, sku: task.project.sku, brand: task.project.brand, marketplace: task.project.marketplace, language: task.project.language, facts: task.project.facts, version: task.project.version };
    const claimed = await this.prisma.workstationTask.updateMany({ where: { id: taskId, tenantId, userId, version: expectedVersion, status: task.status }, data: { status: 'running', runToken, projectSnapshot: snapshot, startedAt: new Date(), finishedAt: null, error: null, version: { increment: 1 } } });
    if (claimed.count !== 1) throw new ConflictException('任务已经更新或正在执行，请刷新');
    try {
      const response = await this.http.request(endpoint.href, {
        method: 'POST', timeoutMs: 60_000,
        headers: { Authorization: `Bearer ${process.env.MIAODA_APP_API_KEY!.trim()}`, 'Content-Type': 'application/json', 'Idempotency-Key': `${taskId}:${runToken}` },
        body: JSON.stringify({ schemaVersion: 1, requestId: runToken, task: { id: task.id, title: task.title, goal: task.goal, plan: task.plan }, project: { name: task.project.name, sku: task.project.sku, brand: task.project.brand, marketplace: task.project.marketplace, language: task.project.language, facts: task.project.facts } }),
      });
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
        await response.body?.cancel().catch(() => {});
        throw new BadGatewayException('妙搭应用未返回成功的 JSON 响应；请检查原应用记录再重试');
      }
      const result = await response.json().catch(() => null);
      // This bridge has its own explicit contract; never guess a vendor SDK envelope.
      if (result?.schemaVersion !== 1 || result?.requestId !== runToken || result?.ok !== true || result?.result == null || Buffer.byteLength(JSON.stringify(result.result)) > 256 * 1024) throw new BadGatewayException('妙搭应用返回不符合桥接协议，需 schemaVersion/requestId/ok/result');
      return await this.prisma.$transaction(async (db) => {
        const updated = await db.workstationTask.updateMany({ where: { id: taskId, tenantId, userId, runToken, status: 'running' }, data: { status: 'review', runToken: null, finishedAt: new Date(), version: { increment: 1 } } });
        if (updated.count !== 1) throw new ConflictException('任务已变更，外部结果未覆盖新状态');
        return db.workstationArtifact.create({ data: { taskId, artifactKey: randomUUID(), version: 1, title: `妙搭应用 · ${task.title}`.slice(0, 160), kind: 'json', sourceType: 'miaoda', sourceAssetIds: [], content: { engine: 'miaoda-http-bridge', requestId: runToken, receivedAt: new Date().toISOString(), result: result.result } } });
      });
    } catch (error) {
      // An unknown remote outcome must be visible. No automatic retry/second POST.
      await this.prisma.workstationTask.updateMany({ where: { id: taskId, tenantId, userId, runToken, status: 'running' }, data: { status: 'failed', runToken: null, error: '妙搭应用调用未能确认完成；请先检查原应用执行记录，避免重复提交', finishedAt: new Date(), version: { increment: 1 } } });
      if (error instanceof BadGatewayException || error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException('妙搭应用响应超时或不可达；请先检查原应用记录，系统不会自动重试');
    }
  }
}
