import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsEmail, IsOptional, IsString } from 'class-validator';
import { AffiliateService } from './affiliate.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class EnrollDto {
  @IsOptional() @IsEmail() payoutEmail?: string;
}

class TrackDto {
  @IsString() referralCode!: string;
  @IsString() visitorId!: string;
  @IsOptional() @IsString() landingPath?: string;
}

class ApproveDto {
  @IsArray() ids!: string[];
}

@ApiTags('affiliate')
@Controller('affiliate')
export class AffiliateController {
  constructor(private readonly aff: AffiliateService) {}

  /** 公开端点：访客带 ?ref=XXX 落地时调用 */
  @Post('track')
  track(@Body() dto: TrackDto) {
    return this.aff.trackReferral(dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('enroll')
  enroll(@CurrentUser() user: AuthUser, @Body() dto: EnrollDto) {
    return this.aff.enroll(user.userId, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.aff.getMyDashboard(user.userId);
  }

  // Admin
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('admin/all')
  list() {
    return this.aff.listAll();
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('admin/approve')
  approve(@Body() dto: ApproveDto) {
    return this.aff.approveCommissions(dto.ids);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('admin/paid')
  paid(@Body() dto: ApproveDto) {
    return this.aff.markPaid(dto.ids);
  }
}
