import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PublishService } from './publish.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { AddPublishTargetDto, CreatePublishProductDto } from './dto/publish.dto';

@ApiTags('publish')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('publish')
export class PublishController {
  constructor(private readonly svc: PublishService) {}

  @Get('channels')
  channels() {
    return { channels: this.svc.supportedChannels() };
  }

  @Get('products')
  listProducts(@CurrentUser() user: AuthUser) {
    return this.svc.listProducts(user.tenantId);
  }

  @Get('products/:id')
  getProduct(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.getProduct(user.tenantId, id);
  }

  @Post('products')
  createProduct(@CurrentUser() user: AuthUser, @Body() body: CreatePublishProductDto) {
    return this.svc.createProduct(user.tenantId, user.userId, body);
  }

  @Post('products/:id/targets')
  addTarget(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: AddPublishTargetDto) {
    return this.svc.addTarget(user.tenantId, id, body.channel);
  }

  @Post('targets/:targetId/export')
  exportTarget(@CurrentUser() user: AuthUser, @Param('targetId', new ParseUUIDPipe()) targetId: string) {
    return this.svc.exportTarget(user.tenantId, targetId);
  }

  @Post('targets/:targetId/validate')
  validate(@CurrentUser() user: AuthUser, @Param('targetId') targetId: string) {
    return this.svc.validateTarget(user.tenantId, targetId);
  }

  @Post('targets/:targetId/publish')
  publishTarget(@CurrentUser() user: AuthUser, @Param('targetId') targetId: string) {
    return this.svc.publishTarget(user.tenantId, targetId);
  }

  @Post('products/:id/publish-all')
  publishAll(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.publishAll(user.tenantId, id);
  }
}
