import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MinLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ChatReceiverService, ChatPlatform } from './chat-receiver.service';

class CreateChatIntegrationDto {
  @IsIn(['slack', 'discord', 'lark'])
  platform!: ChatPlatform;

  @IsOptional()
  @IsString()
  workspaceName?: string;

  @IsString()
  @MinLength(8)
  signingSecret!: string;

  @IsOptional()
  @IsString()
  botToken?: string;

  @IsOptional()
  @IsString()
  defaultAgentRuntime?: string;
}

class UpdateChatIntegrationDto {
  @IsOptional()
  @IsString()
  @MinLength(8)
  signingSecret?: string;

  @IsOptional()
  @IsString()
  botToken?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  defaultAgentRuntime?: string;

  @IsOptional()
  @IsString()
  workspaceName?: string;
}

/**
 * Admin-facing CRUD for ChatIntegration rows. Tenant-scoped via JWT —
 * any user in the tenant can configure integrations for their workspace.
 *
 * The actual webhook receivers (slack/discord/lark controllers) are PUBLIC
 * because they authenticate via platform signatures. This controller is
 * where the operator pastes the signing secret and bot token that those
 * receivers will look up.
 */
@ApiTags('chat-integrations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('chat-integrations')
export class ChatAdminConfigController {
  constructor(private readonly receiver: ChatReceiverService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.receiver.listIntegrations(user.tenantId);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateChatIntegrationDto) {
    return this.receiver.createIntegration({
      tenantId: user.tenantId,
      platform: dto.platform,
      workspaceName: dto.workspaceName,
      signingSecret: dto.signingSecret,
      botToken: dto.botToken,
      defaultAgentRuntime: dto.defaultAgentRuntime,
    });
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateChatIntegrationDto,
  ) {
    return this.receiver.updateIntegration(user.tenantId, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.receiver.deleteIntegration(user.tenantId, id);
  }

  @Get(':id/events')
  events(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('take') take?: string,
  ) {
    const n = Math.min(Math.max(parseInt(take ?? '25', 10) || 25, 1), 100);
    return this.receiver.listRecentEvents(user.tenantId, id, n);
  }
}
