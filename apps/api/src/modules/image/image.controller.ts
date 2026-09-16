import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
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

  @Post('jobs')
  @Quota({ target: 'image.create' })
  @Idempotent({ ttl: '24h', endpoint: 'POST /image/jobs' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateImageJobDto) {
    return this.image.createJob(user.tenantId, user.userId, dto);
  }

  @Get('jobs')
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.image.listJobs(user.tenantId, status);
  }

  @Get('jobs/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.image.getJob(user.tenantId, id);
  }
}
