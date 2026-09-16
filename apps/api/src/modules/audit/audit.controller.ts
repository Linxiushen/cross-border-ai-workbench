import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from './audit.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('audit')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query('action') action?: string,
    @Query('cursor') cursor?: string,
  ) {
    const items = await this.audit.list(user.tenantId, {
      action,
      cursor: cursor ? BigInt(cursor) : undefined,
    });
    return {
      items: items.map((e) => ({ ...e, id: e.id.toString() })),
      nextCursor: items.length === 50 ? items[items.length - 1].id.toString() : null,
    };
  }
}
