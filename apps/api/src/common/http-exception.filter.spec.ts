import 'reflect-metadata';
import { BadRequestException, Controller, Get, Logger, Module, NotFoundException, Res } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Response } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlobalExceptionFilter } from './http-exception.filter';

function fixture(state: Record<string, boolean> = {}) {
  const response: any = { ...state, status: vi.fn(), type: vi.fn(), json: vi.fn(), end: vi.fn() };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  const request = { method: 'GET', url: '/notifications/stream?access_token=never-log-this', id: 'request-1' };
  const host = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }) } as ArgumentsHost;
  return { response, host };
}

afterEach(() => vi.restoreAllMocks());

describe('global exception response lifecycle', () => {
  it('omits authentication query parameters in errors and logs', () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const { response, host } = fixture();
    new GlobalExceptionFilter().catch(new BadRequestException('Invalid request'), host);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.type).toHaveBeenCalledWith('application/problem+json');
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ instance: '/notifications/stream', traceId: 'request-1' }));
    expect(JSON.stringify([warning.mock.calls, response.json.mock.calls])).not.toContain('never-log-this');
  });

  it('ends an already committed stream without trying to send a JSON error', () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const { response, host } = fixture({ headersSent: true });
    new GlobalExceptionFilter().catch(new Error('stream failure'), host);
    expect(response.end).toHaveBeenCalledOnce();
    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
  });

  it('sanitizes the framework missing-route message which also embeds the query', () => {
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const { response, host } = fixture();
    new GlobalExceptionFilter().catch(new NotFoundException('Cannot GET /notifications/stream?access_token=never-log-this'), host);
    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ detail: 'Cannot GET /notifications/stream' }));
    expect(JSON.stringify([warning.mock.calls, response.json.mock.calls])).not.toContain('never-log-this');
  });

  it.each(['destroyed', 'writableEnded'])('does not write to a %s response', (flag) => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const { response, host } = fixture({ [flag]: true });
    new GlobalExceptionFilter().catch(new Error('disconnected'), host);
    expect(response.end).not.toHaveBeenCalled();
    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
  });

  it('handles a real Nest streaming failure after headers without a secondary response exception', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    @Controller()
    class StreamFixture {
      @Get('stream')
      stream(@Res() response: Response) {
        response.type('text/event-stream').write('data: {"type":"started"}\n\n');
        throw new Error('stream-failed-after-headers');
      }
    }
    @Module({ controllers: [StreamFixture] })
    class StreamTestModule {}
    const app = await NestFactory.create(StreamTestModule, { logger: false, abortOnError: false });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    try {
      const result = await request(app.getHttpServer()).get('/stream').expect(200);
      expect(result.text).toBe('data: {"type":"started"}\n\n');
      expect(result.headers['content-type']).toContain('text/event-stream');
    } finally { await app.close(); }
  });
});
