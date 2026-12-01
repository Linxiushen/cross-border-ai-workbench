import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AssetService } from './asset.service';
import { PresignUploadDto, ConfirmUploadDto } from './dto/presign.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { MAX_UPLOAD_BYTES } from './upload-limits';

/** Minimal shape of a multer in-memory file (avoids needing @types/multer). */
interface UploadedFileLike {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

@ApiTags('asset')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('assets')
export class AssetController {
  constructor(private readonly assets: AssetService) {}

  @Post('upload-url')
  async createUploadUrl(@CurrentUser() user: AuthUser, @Body() dto: PresignUploadDto) {
    return this.assets.createUploadIntent({
      tenantId: user.tenantId,
      userId: user.userId,
      filename: dto.filename,
      mimeType: dto.mimeType,
      sizeBytes: dto.sizeBytes,
    });
  }

  @Post('confirm')
  async confirm(@CurrentUser() user: AuthUser, @Body() dto: ConfirmUploadDto) {
    return this.assets.confirmUpload(user.tenantId, dto.assetId);
  }

  /**
   * 直传(multipart/form-data, field "file")。服务端直接收文件落 S3/MinIO，
   * 返回 { publicUrl }。用于 branding logo/favicon 等，前端不必走 presign 两步。
   */
  @Post('upload-direct')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 1, fieldSize: 1024, parts: 3 } }))
  async uploadDirect(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: UploadedFileLike,
    @Body('scope') scope?: string,
  ) {
    if (!file) throw new BadRequestException('file required (multipart field "file")');
    return this.assets.uploadDirect({
      tenantId: user.tenantId,
      userId: user.userId,
      buffer: file.buffer,
      mimeType: file.mimetype,
      originalName: file.originalname,
      scope,
    });
  }

  @Get(':id')
  async getOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.assets.getAsset(user.tenantId, id);
  }

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query('kind') kind?: 'upload' | 'generated',
  ) {
    return this.assets.listAssets(user.tenantId, kind);
  }
}
