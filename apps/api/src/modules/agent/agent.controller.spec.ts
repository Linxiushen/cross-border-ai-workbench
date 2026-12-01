import 'reflect-metadata';
import { INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { EMPTY, throwError } from 'rxjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { ApprovalService } from './runtime/approval.service';
import { MCPRegistry } from '../../mcp/mcp.registry';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AgentCapabilitiesService } from '../agent-capabilities/agent-capabilities.service';

const conversationId = '73194b64-9aa9-4ae2-9536-de8127e9daca';
const messageId = '26049318-81eb-4da7-ad2c-2331dcf69872';
const user = {
  tenantId: '91acac40-2a61-4fe7-972e-c477f98c3aa4',
  userId: '55305cf3-2ef3-4aab-b860-b83ee29f28a8',
  email: 'owner@example.test',
};
const agent = {
  listMessages: vi.fn(async () => []),
  deleteConversation: vi.fn(async () => ({ deleted: true })),
  forkConversation: vi.fn(async () => ({ id: conversationId, messageCount: 1 })),
  listForks: vi.fn(async () => []),
  getOrCreateConversation: vi.fn(async () => ({ id: conversationId })),
  taskConversationId: vi.fn(async () => conversationId),
  converse: vi.fn(() => EMPTY),
};
const approval = { listPendingForConversation: vi.fn(async () => []), decide: vi.fn(async () => ({ status: 'approved' })) };
const capabilities = { list: vi.fn(async () => ({ profiles: [], skills: [], tools: [] })) };

// Use the production controller and validation with inert service doubles;
// this app never connects to a database or model.
@Module({
  controllers: [AgentController],
  providers: [
    { provide: AgentService, useValue: agent },
    { provide: ApprovalService, useValue: approval },
    { provide: MCPRegistry, useValue: {} },
    { provide: AgentCapabilitiesService, useValue: capabilities },
  ],
})
class TestAgentModule {}

const routes = [
  {
    name: 'messages',
    call: (server: any, id: string) => request(server).get(`/api/v1/agent/conversations/${id}/messages`),
    service: agent.listMessages,
    args: [user.tenantId, user.userId, conversationId],
    status: 200,
  },
  {
    name: 'delete',
    call: (server: any, id: string) => request(server).delete(`/api/v1/agent/conversations/${id}`),
    service: agent.deleteConversation,
    args: [user.tenantId, user.userId, conversationId],
    status: 200,
  },
  {
    name: 'fork',
    call: (server: any, id: string) => request(server)
      .post(`/api/v1/agent/conversations/${id}/fork`)
      .send({ atMessageId: messageId, title: 'Another direction' }),
    service: agent.forkConversation,
    args: [{ tenantId: user.tenantId, userId: user.userId, conversationId, atMessageId: messageId, title: 'Another direction' }],
    status: 201,
  },
  {
    name: 'forks',
    call: (server: any, id: string) => request(server).get(`/api/v1/agent/conversations/${id}/forks`),
    service: agent.listForks,
    args: [user.tenantId, user.userId, conversationId],
    status: 200,
  },
  {
    name: 'approvals',
    call: (server: any, id: string) => request(server).get(`/api/v1/agent/conversations/${id}/approvals`),
    service: approval.listPendingForConversation,
    args: [user.tenantId, user.userId, conversationId],
    status: 200,
  },
];

describe('Agent conversation HTTP validation', () => {
  let app: INestApplication;
  let guard: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    guard = vi.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation((context) => {
      context.switchToHttp().getRequest().user = user;
      return true;
    });
    app = await NestFactory.create(TestAgentModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      forbidNonWhitelisted: true,
    }));
    await app.init();
  });

  beforeEach(() => vi.clearAllMocks());

  afterAll(async () => {
    await app?.close();
    guard?.mockRestore();
  });

  it.each(routes)('$name rejects malformed conversation IDs before reaching services', async (route) => {
    const response = await route.call(app.getHttpServer(), 'e2e-report-fixture');
    expect(response.status).toBe(400);
    expect(response.body.message).toContain('uuid');
    for (const service of [...Object.values(agent), ...Object.values(approval)]) {
      expect(service).not.toHaveBeenCalled();
    }
  });

  it.each(routes)('$name accepts UUIDs and preserves the authenticated owner scope', async (route) => {
    const response = await route.call(app.getHttpServer(), conversationId);
    expect(response.status).toBe(route.status);
    expect(route.service).toHaveBeenCalledExactlyOnceWith(...route.args);
  });

  it.each([undefined, '', 'invalid-message'])('fork rejects an invalid message ID (%s) before querying it', async (atMessageId) => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/agent/conversations/${conversationId}/fork`)
      .send({ atMessageId });
    expect(response.status).toBe(400);
    expect(agent.forkConversation).not.toHaveBeenCalled();
  });

  it('converse rejects a malformed conversation ID before creating or loading a conversation', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/agent/converse')
      .send({ text: 'Hello', conversationId: 'e2e-report-fixture' });
    expect(response.status).toBe(400);
    expect(response.body.message).toContain('conversationId must be a UUID');
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
    expect(agent.converse).not.toHaveBeenCalled();
  });

  it.each([undefined, conversationId])('converse permits a new or valid existing conversation (%s)', async (id) => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/agent/converse')
      .send({ text: 'Hello', conversationId: id });
    expect(response.status).toBe(201);
    expect(agent.getOrCreateConversation).toHaveBeenCalledExactlyOnceWith(user.tenantId, user.userId, id);
    expect(agent.converse).toHaveBeenCalledOnce();
  });

  it.each(['task lookup', 'conversation lookup'])('does not open SSE after the client disconnects during %s', async (stage) => {
    const controller = app.get(AgentController);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    if (stage === 'task lookup') {
      agent.taskConversationId.mockImplementationOnce(async () => { await gate; return conversationId; });
    } else {
      agent.getOrCreateConversation.mockImplementationOnce(async () => { await gate; return { id: conversationId }; });
    }
    const response = { destroyed: false, setHeader: vi.fn(), flushHeaders: vi.fn(), end: vi.fn(), on: vi.fn() };
    const result = controller.converse(user, {
      text: 'Run', ...(stage === 'task lookup' ? { taskId: messageId, connectionId: conversationId } : {}),
    }, response as any);
    response.destroyed = true;
    release();
    await result;
    expect(response.flushHeaders).not.toHaveBeenCalled();
    expect(agent.converse).not.toHaveBeenCalled();
    if (stage === 'task lookup') expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
  });

  it('ends a rejected run with one error and one terminal SSE frame', async () => {
    agent.converse.mockReturnValueOnce(throwError(() => new Error('当前对话仍在执行')));
    const response = await request(app.getHttpServer())
      .post('/api/v1/agent/converse').send({ text: 'Continue', conversationId });
    const events = response.text.trim().split('\n\n').map(frame => JSON.parse(frame.slice('data: '.length)));
    expect(events).toEqual([
      { type: 'tool_error', error: '当前对话仍在执行', conversationId },
      { type: 'done', conversationId },
    ]);
  });

  it.each([
    [null],
    [{ assetId: 'invalid-id', cdnUrl: 'https://storage.example/file.txt', mimeType: 'text/plain' }],
    [{ assetId: messageId, cdnUrl: 'x'.repeat(2049), mimeType: 'text/plain' }],
    [{ assetId: messageId, cdnUrl: 'https://storage.example/file.txt', mimeType: 'text/plain', tenantId: user.tenantId }],
    Array.from({ length: 41 }, () => ({ assetId: messageId, cdnUrl: 'https://storage.example/file.txt', mimeType: 'text/plain' })),
    Array.from({ length: 2 }, () => ({ assetId: messageId, cdnUrl: 'https://storage.example/file.txt', mimeType: 'text/plain' })),
  ])('rejects malformed or duplicated attachment references before opening SSE (%j)', async (...items) => {
    const response = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Read these files', attachments: items });
    expect(response.status).toBe(400);
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
    expect(agent.converse).not.toHaveBeenCalled();
  });

  it('scopes capability discovery to the authenticated tenant', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/agent/capabilities');
    expect(response.status).toBe(200);
    expect(capabilities.list).toHaveBeenCalledExactlyOnceWith(user.tenantId);
  });

  it.each([
    { profileId: 'research' },
    { skillKeys: ['evidence-research'] },
  ])('requires an explicit connection for profiles and skills (%j)', async (selection) => {
    const response = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Task', ...selection });
    expect(response.status).toBe(400);
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
  });

  it.each([
    { profileId: 'not-a-profile' },
    { skillKeys: ['skill_01'] },
    { skillKeys: ['code-review', 'code-review'] },
    { skillKeys: ['a', 'b', 'c', 'd', 'e'] },
    { skillKeys: null },
    { skillKeys: [null] },
    { skillKeys: {} },
    { skillKeys: 'code-review' },
  ])('validates selected capabilities before opening SSE (%j)', async (selection) => {
    const response = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Task', connectionId: conversationId, ...selection });
    expect(response.status).toBe(400);
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
    expect(agent.converse).not.toHaveBeenCalled();
  });

  it('forwards skill and profile selection without accepting internal escalation fields', async () => {
    const response = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Task', connectionId: conversationId, profileId: 'coding', skillKeys: ['code-review'] });
    expect(response.status).toBe(201);
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ profileId: 'coding', skillKeys: ['code-review'], tenantId: user.tenantId }));
    agent.converse.mockClear();
    const rejected = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Task', connectionId: conversationId, allowedToolNames: ['ssh_run'] });
    expect(rejected.status).toBe(400);
    expect(agent.converse).not.toHaveBeenCalled();
  });

  it('validates approval IDs and always derives tenant authority from the JWT', async () => {
    const malformed = await request(app.getHttpServer()).post('/api/v1/agent/approvals/not-an-id/approve').send({});
    expect(malformed.status).toBe(400);
    expect(approval.decide).not.toHaveBeenCalled();
    const approved = await request(app.getHttpServer()).post(`/api/v1/agent/approvals/${messageId}/approve`).send({ note: 'Reviewed tool input' });
    expect(approved.status).toBe(201);
    expect(approval.decide).toHaveBeenCalledExactlyOnceWith({ approvalId: messageId, tenantId: user.tenantId, decidedBy: user.userId, status: 'approved', note: 'Reviewed tool input' });
  });

  it('validates task ownership before opening a stream and reuses its bound conversation', async () => {
    const response = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Execute confirmed plan', taskId: messageId, connectionId: conversationId });
    expect(response.status).toBe(201);
    expect(agent.taskConversationId).toHaveBeenCalledWith(user.tenantId, user.userId, messageId, undefined);
    expect(agent.getOrCreateConversation).toHaveBeenCalledWith(user.tenantId, user.userId, conversationId);
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ taskId: messageId }));
  });

  it('refuses demo execution and malformed task references before creating a conversation', async () => {
    for (const payload of [{ taskId: messageId }, { taskId: 'not-a-task', connectionId: conversationId }]) {
      const response = await request(app.getHttpServer()).post('/api/v1/agent/converse').send({ text: 'Execute', ...payload });
      expect(response.status).toBe(400);
    }
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
  });
});
