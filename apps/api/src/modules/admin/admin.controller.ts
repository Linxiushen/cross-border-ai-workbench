import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';
import { AdminService } from './admin.service';
import { AdminGuard } from './admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

class SetPlanDto {
  @IsString() plan!: string;
}

class QuotaOverrideDto {
  @IsInt() @Min(1) dailyCap!: number;
  @IsInt() @Min(1) monthlyCap!: number;
  @IsOptional() @IsString() notes?: string;
}

class GrantDto {
  @IsInt() amount!: number;
  @IsString() reason!: string;
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('kpi')
  kpi() {
    return this.admin.systemKpi();
  }

  @Get('tenants')
  tenants(@Query('search') search?: string, @Query('limit') limit?: string) {
    return this.admin.listTenants({ search, limit: limit ? parseInt(limit) : undefined });
  }

  @Get('tenants/:id')
  tenant(@Param('id') id: string) {
    return this.admin.getTenant(id);
  }

  @Put('tenants/:id/plan')
  setPlan(@Param('id') id: string, @Body() dto: SetPlanDto) {
    return this.admin.setTenantPlan(id, dto.plan);
  }

  @Put('tenants/:id/quota')
  setQuota(@Param('id') id: string, @Body() dto: QuotaOverrideDto) {
    return this.admin.setQuotaOverride(id, dto.dailyCap, dto.monthlyCap, dto.notes);
  }

  @Post('tenants/:id/grant')
  grant(@Param('id') id: string, @Body() dto: GrantDto) {
    return this.admin.grantCredits(id, dto.amount, dto.reason);
  }

  @Post('users/:id/disable')
  disableUser(@Param('id') id: string) {
    return this.admin.forceDisableUser(id);
  }

  @Get('signups')
  signups(@Query('limit') limit?: string) {
    return this.admin.recentSignups(limit ? parseInt(limit) : 20);
  }

  @Get('errors')
  errors(@Query('limit') limit?: string) {
    return this.admin.recentErrors(limit ? parseInt(limit) : 20);
  }
}
