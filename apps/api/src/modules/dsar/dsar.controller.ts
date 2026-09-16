import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';
import { DsarService } from './dsar.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class ConfirmDeleteDto {
  @IsString()
  @IsIn(['DELETE MY ACCOUNT'])
  confirm!: string;
}

@ApiTags('dsar')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('dsar')
export class DsarController {
  constructor(private readonly dsar: DsarService) {}

  @Post('export')
  exportData(@CurrentUser() user: AuthUser) {
    return this.dsar.requestExport(user.tenantId, user.userId);
  }

  @Post('delete')
  deleteAccount(@CurrentUser() user: AuthUser, @Body() _dto: ConfirmDeleteDto) {
    return this.dsar.requestDeletion(user.tenantId, user.userId);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.dsar.listRequests(user.tenantId, user.userId);
  }
}
