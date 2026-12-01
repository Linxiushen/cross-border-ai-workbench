import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthUser } from '../../common/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateInformationDto, PreviewInformationDto, UpdateInformationDto } from './information.dto';
import { INFORMATION_PRESETS, InformationService } from './information.service';

@ApiTags('information')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('information')
export class InformationController {
  constructor(private readonly service: InformationService) {}
  @Get('presets') presets() { return INFORMATION_PRESETS; }
  @Get('sources') list(@CurrentUser() user: AuthUser) { return this.service.list(user.tenantId, user.userId); }
  @Get('digest') digest(@CurrentUser() user: AuthUser) { return this.service.digest(user.tenantId); }
  @Post('preview') @Throttle({ default: { limit: 10, ttl: 60_000 } })
  preview(@CurrentUser() user: AuthUser, @Body() dto: PreviewInformationDto) { return this.service.preview(user.tenantId, user.userId, dto); }
  @Post('sources') @Throttle({ default: { limit: 6, ttl: 60_000 } })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateInformationDto) { return this.service.create(user.tenantId, user.userId, dto); }
  @Put('sources/:id') update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInformationDto) { return this.service.update(user.tenantId, user.userId, id, dto); }
  @Delete('sources/:id') remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.remove(user.tenantId, user.userId, id); }
  @Post('sources/:id/refresh') @Throttle({ default: { limit: 12, ttl: 60_000 } })
  refresh(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.refresh(user.tenantId, user.userId, id); }
}
