import { Body, Controller, Delete, Get, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { RagService } from './rag.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class IngestDto {
  @IsString() @IsNotEmpty() @MaxLength(200) title!: string;
  @IsString() @MinLength(20) @MaxLength(1_000_000) text!: string;
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @IsOptional() @IsString() @MaxLength(4096) uri?: string;
  @IsOptional() @IsString() @MaxLength(200) mimeType?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(32) @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(64, { each: true }) tags?: string[];
}

class RetrieveDto {
  @IsString() @IsNotEmpty() @MaxLength(4000) query!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(32) @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(64, { each: true }) tags?: string[];
}

@ApiTags('rag')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('rag')
export class RagController {
  constructor(private readonly rag: RagService) {}

  /** 上传/粘贴一段文本到知识库，自动切块+embed */
  @Post('ingest')
  async ingest(@CurrentUser() user: AuthUser, @Body() dto: IngestDto, @Res({ passthrough: true }) res: Response) {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort(new Error('知识入库请求已取消'));
    res.once('close', abort);
    try { return await this.rag.ingest({
      tenantId: user.tenantId,
      userId: user.userId,
      title: dto.title,
      text: dto.text,
      source: dto.source,
      uri: dto.uri,
      mimeType: dto.mimeType,
      tags: dto.tags,
      signal: ctrl.signal,
    }); } finally { res.off('close', abort); }
  }

  /** 直接检索接口（前端测试 / debug 用，runtime 走 knowledge_search 工具） */
  @Post('retrieve')
  async retrieve(@CurrentUser() user: AuthUser, @Body() dto: RetrieveDto, @Res({ passthrough: true }) res: Response) {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort(new Error('知识检索请求已取消'));
    res.once('close', abort);
    try { return await this.rag.retrieve({ tenantId: user.tenantId, query: dto.query, tags: dto.tags, topK: 5, signal: ctrl.signal }); }
    finally { res.off('close', abort); }
  }

  @Get('docs')
  listDocs(@CurrentUser() user: AuthUser) {
    return this.rag.listDocs(user.tenantId);
  }

  @Delete('docs/:id')
  deleteDoc(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.rag.deleteDoc(user.tenantId, id);
  }
}
