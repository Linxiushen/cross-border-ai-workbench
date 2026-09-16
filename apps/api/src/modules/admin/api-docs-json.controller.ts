import { Controller, Get, Logger, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from './admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

/**
 * Admin-only OpenAPI JSON pass-through
 *
 * SwaggerModule.setup('api/docs', app, doc) 在 main.ts 中会同时挂载:
 *   - GET /api/docs        —— Swagger UI 页面
 *   - GET /api/docs-json   —— 原始 OpenAPI JSON (无鉴权,Nest 默认行为)
 *
 * 为了:
 *   1) 给前端 /api-docs 页面提供同源、带鉴权的 OpenAPI source(避免 CORS / token 暴露)
 *   2) 把 OpenAPI JSON 也纳入 admin-only 范畴,生产环境可以靠 helmet + 这个 guard 一起把
 *      Swagger UI 关掉(若需要),不影响 admin 工具继续用 JSON
 *
 * 本控制器走 admin 模块下挂载,所以路径是 /api/v1/admin/api-docs-json.
 * 它内部把请求转发到 self 的 /api/docs-json(无版本前缀,Swagger 自挂的路径)并把结果原样返回.
 */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin')
export class ApiDocsJsonController {
  private readonly logger = new Logger(ApiDocsJsonController.name);
  private cachedAt = 0;
  private cached: any = null;
  private readonly TTL_MS = 60_000;

  @Get('api-docs-json')
  async getOpenApi(): Promise<any> {
    const now = Date.now();
    if (this.cached && now - this.cachedAt < this.TTL_MS) {
      return this.cached;
    }

    const port = process.env.API_PORT || process.env.PORT || '3001';
    const base = process.env.SELF_BASE_URL || `http://127.0.0.1:${port}`;
    const url = `${base.replace(/\/$/, '')}/api/docs-json`;

    try {
      const res = await fetch(url);
      if (!res.ok) {
        this.logger.warn(`upstream swagger-json fetch failed: ${res.status}`);
        return this.fallbackEmptyDoc();
      }
      const doc = await res.json();
      this.cached = doc;
      this.cachedAt = now;
      return doc;
    } catch (err) {
      this.logger.warn(`swagger-json fetch error: ${(err as Error).message}`);
      return this.fallbackEmptyDoc();
    }
  }

  private fallbackEmptyDoc() {
    return {
      openapi: '3.0.0',
      info: {
        title: 'Neptune.AI API',
        version: '0.0.0',
        description: 'OpenAPI document unavailable (upstream fetch failed).',
      },
      paths: {},
      components: {},
      tags: [],
    };
  }
}
