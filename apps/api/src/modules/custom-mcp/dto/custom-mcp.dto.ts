import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * CustomMcpTool DTOs
 *
 * 设计要点:
 *   - name 必须形如 `[a-z][a-z0-9_-]{2,63}` —— 与 MCPRegistry 工具名风格保持一致；
 *     也避免 tenants 创建出能跟内置工具同名混淆。
 *   - endpoint 必须以 http:// 或 https:// 开头；service 层会再次做 SSRF 校验
 *     （拒 10.0.0.0/8 / 192.168.0.0/16 / 127.0.0.0/8 / 169.254.0.0/16）。
 *   - inputSchema 必须是 object — 在 service 层会浅校验 type=='object'，
 *     防止租户写出能让 frontend SchemaForm 渲染崩溃的怪 schema。
 *   - method 限定 GET / POST，避免乱用 DELETE / PATCH 触发对端业务副作用。
 */

const NAME_RE = /^[a-z][a-z0-9_-]{2,63}$/;

export class CreateCustomMcpToolDto {
  @ApiProperty({ description: '工具名，租户内唯一，[a-z][a-z0-9_-]{2,63}' })
  @IsString()
  @Length(3, 64)
  @Matches(NAME_RE, {
    message: 'name must match ^[a-z][a-z0-9_-]{2,63}$',
  })
  name!: string;

  @ApiProperty({ description: '工具描述 —— 会被 LLM 看到，越精确越好' })
  @IsString()
  @Length(1, 500)
  description!: string;

  @ApiProperty({ description: '目标 HTTP 端点 URL，必须 http(s)://' })
  @IsString()
  @Length(8, 2048)
  endpoint!: string;

  @ApiPropertyOptional({ description: '请求方法 — GET 或 POST', default: 'POST' })
  @IsOptional()
  @IsString()
  @IsIn(['GET', 'POST'])
  method?: 'GET' | 'POST';

  @ApiPropertyOptional({
    description: '可选: 完整 Authorization 头，例如 "Bearer xxx"；加密保存，API 仅返回是否已配置',
  })
  @IsOptional()
  @IsString()
  @Length(1, 1024)
  authHeader?: string;

  @ApiProperty({
    description: '输入参数 JSON Schema（必须 type=object）',
  })
  @IsObject()
  inputSchema!: Record<string, unknown>;

  @ApiPropertyOptional({ description: '可选: 输出 JSON Schema' })
  @IsOptional()
  @IsObject()
  outputSchema?: Record<string, unknown>;

  @ApiPropertyOptional({ description: '是否启用，默认 true' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateCustomMcpToolDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 500)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(8, 2048)
  endpoint?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsIn(['GET', 'POST'])
  method?: 'GET' | 'POST';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, 1024)
  authHeader?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  outputSchema?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class InvokeCustomMcpDto {
  @ApiProperty({ description: '工具输入 JSON —— 会直接作为 fetch 的 body（POST）或 query（GET）' })
  @IsObject()
  input!: Record<string, unknown>;
}

export class ListCustomMcpQueryDto {
  @ApiPropertyOptional({ description: '只返回 enabled=true 的工具' })
  @IsOptional()
  // With enableImplicitConversion on, Boolean('false') would be true. Parse the
  // query string explicitly so ?onlyEnabled=false actually means false.
  @Transform(({ value }) => (value === undefined ? undefined : value === true || value === 'true' || value === '1'))
  @IsBoolean()
  onlyEnabled?: boolean;

  @ApiPropertyOptional({ description: '搜索关键字 — 命中 name / description' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  q?: string;
}

export class ListCallsQueryDto {
  @ApiPropertyOptional({ description: '页大小 1~100，默认 50' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
