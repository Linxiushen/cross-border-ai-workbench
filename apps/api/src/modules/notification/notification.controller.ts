import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { NotificationService } from './notification.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('notification')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationController {
  constructor(private readonly svc: NotificationService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('unreadOnly') unreadOnly?: string, @Query('limit') limit?: string) {
    return this.svc.list(user.tenantId, user.userId, {
      unreadOnly: unreadOnly === 'true',
      limit: limit ? parseInt(limit, 10) : 50,
    });
  }

  @Get('unread-count')
  async unreadCount(@CurrentUser() user: AuthUser) {
    return { count: await this.svc.unreadCount(user.tenantId, user.userId) };
  }

  @Post('mark-read')
  markRead(@CurrentUser() user: AuthUser, @Body() body: { ids: string[] }) {
    return this.svc.markRead(user.tenantId, user.userId, body.ids ?? []);
  }

  @Post('mark-all-read')
  markAllRead(@CurrentUser() user: AuthUser) {
    return this.svc.markAllRead(user.tenantId, user.userId);
  }

  @Get('preferences')
  getPrefs(@CurrentUser() user: AuthUser) {
    return this.svc.getPreferences(user.tenantId, user.userId);
  }

  @Post('preferences')
  updatePrefs(@CurrentUser() user: AuthUser, @Body() body: { channels?: any; quietHours?: any; emailDigest?: string }) {
    return this.svc.updatePreferences(user.tenantId, user.userId, body);
  }
}
