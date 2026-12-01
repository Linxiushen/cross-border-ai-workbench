import 'reflect-metadata';
import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AssetController } from './asset.controller';
import { AssetService } from './asset.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MAX_UPLOAD_BYTES } from './upload-limits';

describe('multipart upload limits over HTTP', () => {
  let app: INestApplication;
  const uploadDirect = vi.fn().mockResolvedValue({ assetId: 'uploaded' });
  beforeAll(async () => {
    @Module({ controllers: [AssetController], providers: [
      { provide: AssetService, useValue: { uploadDirect } },
    ] })
    class FixtureModule {}
    app = await NestFactory.create(FixtureModule, { logger: false });
    // This fixture isolates multipart enforcement from JWT and storage services.
    app.use((req: any, _res: any, next: () => void) => { req.user = { userId: 'user', tenantId: 'tenant' }; next(); });
    vi.spyOn(JwtAuthGuard.prototype, 'canActivate').mockReturnValue(true);
    await app.init();
  });
  afterAll(async () => { await app?.close(); vi.restoreAllMocks(); });

  it('accepts a supported multipart shape', async () => {
    await request(app.getHttpServer()).post('/assets/upload-direct')
      .field('scope', 'chat').attach('file', Buffer.from('data'), 'sample.txt').expect(201);
    expect(uploadDirect).toHaveBeenCalledTimes(1);
  });

  it('rejects excessive form fields before calling the service', async () => {
    uploadDirect.mockClear();
    await request(app.getHttpServer()).post('/assets/upload-direct')
      .field('scope', 'chat').field('extra', 'ignored').attach('file', Buffer.from('data'), 'sample.txt').expect(400);
    expect(uploadDirect).not.toHaveBeenCalled();
  });

  it('rejects a file above 50 MiB in the multipart parser', async () => {
    uploadDirect.mockClear();
    await request(app.getHttpServer()).post('/assets/upload-direct')
      .attach('file', Buffer.alloc(MAX_UPLOAD_BYTES + 1), 'large.txt').expect(413);
    expect(uploadDirect).not.toHaveBeenCalled();
  });
});
