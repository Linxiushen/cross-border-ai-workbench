import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ImageService } from './image.service';
import { CreateImageJobDto } from './dto/create-job.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { Idempotent } from '../../common/idempotency/idempotency.decorator';
import { Quota } from '../../common/quota/quota.decorator';

@ApiTags('image')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('image')
export class ImageController {
  constructor(private readonly image: ImageService) {}

  @Get('provider')
  provider() { return this.image.providerStatus(); }

  @Post('jobs')
  @Quota({ target: 'image.create' })
  @Idempotent({ ttl: '24h', endpoint: 'POST /image/jobs' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateImageJobDto) {
    return this.image.createJob(user.tenantId, user.userId, dto);
  }

  @Post('jobs/:id/reconcile')
  reconcile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.image.reconcile(user.tenantId, user.userId, id); }

  @Get('jobs')
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.image.listJobs(user.tenantId, status, user.userId);
  }

  @Get('jobs/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.image.getJob(user.tenantId, id, user.userId);
  }
}
