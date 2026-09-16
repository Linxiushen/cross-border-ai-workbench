import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString } from 'class-validator';
import { ImportService } from './import.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class StartImportDto {
  @IsString() assetId!: string;
}

@ApiTags('import')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('import')
export class ImportController {
  constructor(private readonly imp: ImportService) {}

  @Post('start')
  start(@CurrentUser() user: AuthUser, @Body() dto: StartImportDto) {
    return this.imp.startImport({ tenantId: user.tenantId, userId: user.userId, assetId: dto.assetId });
  }

  @Get('jobs')
  list(@CurrentUser() user: AuthUser) {
    return this.imp.listJobs(user.tenantId);
  }

  @Get('jobs/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.imp.getJob(user.tenantId, id);
  }
}
