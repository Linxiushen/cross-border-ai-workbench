import 'reflect-metadata';

// Prisma BigInt 字段（asset id / model_usage token 计数等）默认无法被 JSON.stringify 序列化，
// 会让任何返回含 BigInt 的响应 500。全局让 BigInt 以字符串形式序列化。
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

import { initTracing, shutdownTracing } from './common/tracing.init';
initTracing();

import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger as PinoLogger } from 'nestjs-pino';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { loadEnv } from './common/env';
import { GlobalExceptionFilter } from './common/http-exception.filter';
import { initSentry } from './common/sentry.init';
import { AuditInterceptor } from './modules/audit/audit.interceptor';
import { MetricsInterceptor } from './modules/metrics/metrics.interceptor';

async function bootstrap() {
  const env = loadEnv();
  initSentry();

  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });

  app.useLogger(app.get(PinoLogger));
  app.use(helmet({ contentSecurityPolicy: false }));
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      // Query/route params arrive as strings; DTOs type them as `number` with
      // @IsInt/@Min/@Max but no @Type → without implicit conversion the string
      // fails @IsInt → 400 "加载失败" on every list endpoint (?limit=…). Coerce
      // primitives to their declared types. (The only boolean query field,
      // onlyEnabled, has an explicit @Transform so the Boolean('false')→true
      // quirk can't bite.)
      transformOptions: { enableImplicitConversion: true },
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(app.get(MetricsInterceptor), app.get(AuditInterceptor));
  app.enableCors({
    // Self-hosted deployments explicitly provide their browser origins.
    origin:
      env.NODE_ENV === 'production'
        ? (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
        : true,
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  });

  const swagger = new DocumentBuilder()
    .setTitle('Neptune.AI API')
    .setDescription('Cross-border e-commerce AI platform')
    .setVersion(process.env.npm_package_version ?? '0.1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swagger));

  process.on('SIGTERM', async () => { await shutdownTracing(); process.exit(0); });

  await app.listen(env.API_PORT);
  const logger = app.get(PinoLogger);
  logger.log(`API ready on http://localhost:${env.API_PORT}/api/v1  ·  docs: /api/docs  ·  env=${env.NODE_ENV}`);
}

bootstrap();
