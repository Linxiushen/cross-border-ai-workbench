import {
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Tool catalog query DTO — used by GET /v1/tools/catalog.
 *
 * Pagination is offset-based (`page` + `pageSize`) since MCPRegistry.list()
 * returns the whole in-memory definition set; no cursor semantics are needed
 * and an explicit page number is friendlier to the UI grid.
 */
export class ListToolsQueryDto {
  @ApiPropertyOptional({ description: '页码，从 1 开始；默认 1' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;

  @ApiPropertyOptional({ description: '每页大小 1~100，默认 24' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @ApiPropertyOptional({ description: '搜索关键字 — 命中 name / description' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  q?: string;

  @ApiPropertyOptional({ description: '按类别过滤（按工具 name 前缀派生）' })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  category?: string;
}

/**
 * Invoke a registered MCP tool from the debugger UI.
 *
 * 严格通过 owner/admin 鉴权 —— 这是一个 "运行任何工具" 的入口，
 * 必须只给受信运营人员；普通租户走 agent runtime。
 */
export class InvokeToolDto {
  @ApiProperty({ description: '工具名（必须已在 MCPRegistry 中注册）' })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ description: '工具输入 JSON —— 由前端按 input_schema 表单生成器组装' })
  @IsObject()
  input!: Record<string, unknown>;
}
