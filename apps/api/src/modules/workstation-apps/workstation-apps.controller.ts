import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsUUID, IsInt, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkstationAppsService } from './workstation-apps.service';
import { MiaodaBridgeService } from './miaoda-bridge.service';

class RunMiaodaDto {
  @IsUUID() taskId!: string;
  @IsInt() @Min(1) expectedVersion!: number;
}

class ImportConversationDto {
  @IsUUID() conversationId!: string;
  @IsOptional() @IsIn(['outline', 'ai']) mode?: 'outline' | 'ai';
}

@ApiTags('workstation-apps')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workstation-apps')
export class WorkstationAppsController {
  constructor(private readonly service: WorkstationAppsService, private readonly miaoda: MiaodaBridgeService) {}
  @Get('miaoda/status')
  miaodaStatus(@CurrentUser() user: AuthUser) { return this.miaoda.status(user.tenantId, user.userId); }
  @Post('miaoda/run')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  miaodaRun(@CurrentUser() user: AuthUser, @Body() body: RunMiaodaDto) { return this.miaoda.run(user.tenantId, user.userId, body.taskId, body.expectedVersion); }
  @Get('catalog') catalog() { return this.service.catalog(); }
  @Get('chatgraph/status') status() { return this.service.status(); }
  @Get('chatgraph/export/:conversationId')
  export(@CurrentUser() user: AuthUser, @Param('conversationId', ParseUUIDPipe) id: string) {
    return this.service.export(user.tenantId, user.userId, id);
  }
  @Get('chatgraph/project/:conversationId')
  project(@CurrentUser() user: AuthUser, @Param('conversationId', ParseUUIDPipe) id: string) {
    return this.service.project(user.tenantId, user.userId, id);
  }
  @Post('chatgraph/import')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  import(@CurrentUser() user: AuthUser, @Body() body: ImportConversationDto) {
    return this.service.import(user.tenantId, user.userId, body.conversationId, body.mode);
  }
}
