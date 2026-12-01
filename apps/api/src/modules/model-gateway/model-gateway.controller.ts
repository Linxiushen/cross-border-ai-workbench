import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateModelConnectionDto, TestModelConnectionDto, UpdateModelConnectionDto } from './model-gateway.dto';
import { ModelGatewayService } from './model-gateway.service';
import { MODEL_PROVIDER_PRESETS } from './provider-catalog';

@ApiTags('model-gateway')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('model-gateway')
export class ModelGatewayController {
  constructor(private readonly service: ModelGatewayService) {}

  @Get('providers')
  providers() { return { providers: MODEL_PROVIDER_PRESETS }; }

  @Get('connections')
  list(@CurrentUser() user: AuthUser) { return this.service.list(user.tenantId); }

  @Get('models')
  models(@CurrentUser() user: AuthUser) { return this.service.models(user.tenantId); }

  @Post('connections')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateModelConnectionDto) {
    return this.service.create(user.tenantId, user.userId, dto);
  }

  @Put('connections/:id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateModelConnectionDto) {
    return this.service.update(user.tenantId, user.userId, id, dto);
  }

  @Delete('connections/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.remove(user.tenantId, user.userId, id); }

  @Post('connections/:id/discover')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  discover(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.discover(user.tenantId, user.userId, id);
  }

  @Post('connections/:id/test')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  test(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TestModelConnectionDto) {
    return this.service.test(user.tenantId, user.userId, id, dto);
  }
}
