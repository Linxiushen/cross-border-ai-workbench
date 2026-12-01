import 'reflect-metadata';
import { INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkstationProjectsController } from './workstation-projects.controller';
import { WorkstationProjectsService } from './workstation-projects.service';

const projectId = '48f0eb22-aa49-458d-85a3-c7bbdab3913a';
const artifactId = '93388635-938a-42fb-b320-37a9e328a48e';
const user = { tenantId: 'tenant-jwt', userId: 'user-jwt' };
const service = {
  createProject: vi.fn(async () => ({ id: projectId })),
  updateProject: vi.fn(async () => ({ id: projectId, version: 2 })),
  createTask: vi.fn(async () => ({ id: projectId, status: 'draft' })),
  getTask: vi.fn(async () => ({ id: projectId })),
  createArtifact: vi.fn(async () => ({ id: artifactId })),
  reviewArtifact: vi.fn(async () => ({ id: projectId, status: 'review' })),
  confirmPlan: vi.fn(async () => ({ id: projectId, status: 'ready' })),
  exportTask: vi.fn(async () => ({ content: '# Verified report', filename: 'task.md', mimeType: 'text/markdown; charset=utf-8' })),
};
@Module({ controllers: [WorkstationProjectsController], providers: [{ provide: WorkstationProjectsService, useValue: service }] })
class TestWorkstationModule {}

describe('Workstation HTTP authority and validation', () => {
  let app: INestApplication;
  let guard: ReturnType<typeof vi.spyOn>;
  beforeAll(async () => {
    guard = vi.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation((context) => { context.switchToHttp().getRequest().user = user; return true; });
    app = await NestFactory.create(TestWorkstationModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, transformOptions: { enableImplicitConversion: true }, forbidNonWhitelisted: true }));
    await app.init();
  });
  beforeEach(() => vi.clearAllMocks());
  afterAll(async () => { await app?.close(); guard?.mockRestore(); });

  it('derives project authority from JWT and refuses owner fields in the body', async () => {
    const created = await request(app.getHttpServer()).post('/api/v1/workstation/projects').send({ name: 'Verified project', facts: 'User supplied fact' });
    expect(created.status).toBe(201);
    expect(service.createProject).toHaveBeenCalledWith(user.tenantId, user.userId, expect.objectContaining({ name: 'Verified project' }));
    const forged = await request(app.getHttpServer()).post('/api/v1/workstation/projects').send({ name: 'Forged', userId: 'other-user', tenantId: 'other-tenant' });
    expect(forged.status).toBe(400);
    expect(service.createProject).toHaveBeenCalledOnce();
  });

  it.each([{ name: null }, { name: 'x'.repeat(161) }, { name: 'Valid', facts: null }, { name: 'Valid', sourceAssetIds: null }, { name: 'Valid', sourceAssetIds: [projectId, projectId] }])('rejects malformed project fields (%j)', async (body) => {
    expect((await request(app.getHttpServer()).post('/api/v1/workstation/projects').send(body)).status).toBe(400);
    expect(service.createProject).not.toHaveBeenCalled();
  });

  it('requires a positive optimistic version before modifying a record', async () => {
    for (const expectedVersion of [undefined, 0, -1, 1.5]) {
      const result = await request(app.getHttpServer()).patch(`/api/v1/workstation/projects/${projectId}`).send({ name: 'Changed', expectedVersion });
      expect(result.status).toBe(400);
    }
    expect(service.updateProject).not.toHaveBeenCalled();
  });

  it('rejects malformed path IDs before reading data', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/workstation/tasks/not-a-uuid')).status).toBe(400);
    expect(service.getTask).not.toHaveBeenCalled();
  });

  it('does not accept client statuses or a fabricated plan origin', async () => {
    const result = await request(app.getHttpServer()).post(`/api/v1/workstation/projects/${projectId}/tasks`).send({ title: 'A task', goal: 'Use real data', templateKey: 'operations-report', mode: 'plan', status: 'completed', planSource: 'ai' });
    expect(result.status).toBe(400);
    expect(service.createTask).not.toHaveBeenCalled();
  });

  it('does not accept forged provenance or source message fields on manual artifacts', async () => {
    const result = await request(app.getHttpServer()).post(`/api/v1/workstation/tasks/${projectId}/artifacts`).send({ expectedVersion: 1, title: 'Fake result', kind: 'markdown', content: 'Claim', sourceType: 'agent', sourceMessageId: artifactId });
    expect(result.status).toBe(400);
    expect(service.createArtifact).not.toHaveBeenCalled();
  });

  it('forwards a review decision with JWT ownership and exact optimistic version', async () => {
    const result = await request(app.getHttpServer()).post(`/api/v1/workstation/tasks/${projectId}/artifacts/${artifactId}/review`).send({ expectedVersion: 3, decision: 'changes_requested', note: 'Need source evidence' });
    expect(result.status).toBe(201);
    expect(service.reviewArtifact).toHaveBeenCalledWith(user.tenantId, user.userId, projectId, artifactId, expect.objectContaining({ expectedVersion: 3, decision: 'changes_requested' }));
  });

  it('downloads content with an explicit safe filename and content type', async () => {
    const result = await request(app.getHttpServer()).get(`/api/v1/workstation/tasks/${projectId}/export?format=markdown`);
    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toContain('text/markdown');
    expect(result.headers['content-disposition']).toBe('attachment; filename="task.md"');
    expect(result.text).toBe('# Verified report');
  });
});
