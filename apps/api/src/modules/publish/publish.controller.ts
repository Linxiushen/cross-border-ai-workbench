import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PublishService } from './publish.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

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
  createProduct(@CurrentUser() user: AuthUser, @Body() body: any) {
    return this.svc.createProduct({ tenantId: user.tenantId, userId: user.userId, ...body });
  }

  @Post('products/:id/targets')
  addTarget(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: { channel: string }) {
    return this.svc.addTarget(user.tenantId, id, body.channel);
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
