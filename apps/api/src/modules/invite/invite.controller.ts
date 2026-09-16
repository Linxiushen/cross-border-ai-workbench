import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { InviteService } from './invite.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class GenerateDto {
  @IsInt() @Min(1) @Max(1000) count!: number;
  @IsOptional() @IsInt() bonusCredits?: number;
  @IsOptional() @IsString() bonusPlan?: string;
  @IsOptional() @IsInt() maxUses?: number;
  @IsOptional() @IsString() note?: string;
  @IsOptional() @IsString() expiresAt?: string;
}

@ApiTags('invite')
@Controller('invites')
export class InviteController {
  constructor(private readonly invites: InviteService) {}

  /** 公开端点：注册页用来预检 code */
  @Get('validate')
  validate(@Query('code') code: string) {
    return this.invites.validate(code);
  }

  /** Admin: 生成 */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('generate')
  generate(@CurrentUser() user: AuthUser, @Body() dto: GenerateDto) {
    return this.invites.generate({
      ...dto,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
      createdBy: user.userId,
    });
  }

  /** Admin: 列表 */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get()
  list(@Query('active') active?: string) {
    return this.invites.list({ active: active === 'true' });
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete(':id')
  revoke(@Param('id') id: string) {
    return this.invites.revoke(id);
  }
}
