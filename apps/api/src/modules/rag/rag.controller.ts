import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { RagService } from './rag.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class IngestDto {
  @IsString() title!: string;
  @IsString() text!: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() uri?: string;
  @IsOptional() @IsString() mimeType?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
}

class RetrieveDto {
  @IsString() query!: string;
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
}

@ApiTags('rag')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('rag')
export class RagController {
  constructor(private readonly rag: RagService) {}

  /** 上传/粘贴一段文本到知识库，自动切块+embed */
  @Post('ingest')
  ingest(@CurrentUser() user: AuthUser, @Body() dto: IngestDto) {
    return this.rag.ingest({
      tenantId: user.tenantId,
      userId: user.userId,
      title: dto.title,
      text: dto.text,
      source: dto.source,
      uri: dto.uri,
      mimeType: dto.mimeType,
      tags: dto.tags,
    });
  }

  /** 直接检索接口（前端测试 / debug 用，runtime 走 knowledge_search 工具） */
  @Post('retrieve')
  retrieve(@CurrentUser() user: AuthUser, @Body() dto: RetrieveDto) {
    return this.rag.retrieve({ tenantId: user.tenantId, query: dto.query, tags: dto.tags, topK: 5 });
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
