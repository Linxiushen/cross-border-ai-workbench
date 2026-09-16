import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  APPROVAL_TARGETS,
  ApprovalService,
  ApprovalStatus,
} from './approval.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

const ALLOWED_STATUS: ApprovalStatus[] = ['pending', 'approved', 'denied', 'expired'];

class UpsertPolicyDto {
  @IsString() @IsIn([...APPROVAL_TARGETS]) target!: string;
  @IsOptional() @IsObject() threshold?: Record<string, unknown> | null;
  @IsOptional() @IsBoolean() requireApproval?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

class CreateRequestDto {
  @IsString() @IsIn([...APPROVAL_TARGETS]) target!: string;
  @IsObject() payload!: Record<string, unknown>;
}

class ReviewDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/**
 * /approvals — HITL approval surface
 *
 * Routing notes (avoid catch-all collisions):
 *   - Specific routes ("policies", "pending", "mine", "history", "sweep") are
 *     declared BEFORE any "/:id" handler so Nest matches the literal first.
 *   - Review actions (approve / deny) are admin-only (AdminGuard).
 *   - Listing your own pending requests does NOT require admin.
 */
@ApiTags('approval')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('approvals')
export class ApprovalController {
  constructor(private readonly svc: ApprovalService) {}

  // ────────── Policy CRUD (admin only) ──────────

  @Get('policies')
  @UseGuards(AdminGuard)
  listPolicies(@CurrentUser() user: AuthUser) {
    return this.svc.listPolicies(user.tenantId);
  }

  @Put('policies')
  @UseGuards(AdminGuard)
  upsertPolicy(@CurrentUser() user: AuthUser, @Body() dto: UpsertPolicyDto) {
    return this.svc.upsertPolicy({
      tenantId: user.tenantId,
      target: dto.target,
      threshold: dto.threshold ?? null,
      requireApproval: dto.requireApproval,
      enabled: dto.enabled,
    });
  }

  @Delete('policies/:id')
  @UseGuards(AdminGuard)
  deletePolicy(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.deletePolicy(user.tenantId, id);
  }

  // ────────── Targets enumeration (any authenticated user) ──────────

  @Get('targets')
  targets() {
    return { targets: APPROVAL_TARGETS };
  }

  // ────────── Request queries ──────────

  /** Admin: list ALL pending in the tenant (filterable by target). */
  @Get('pending')
  @UseGuards(AdminGuard)
  listPending(
    @CurrentUser() user: AuthUser,
    @Query('target') target?: string,
    @Query('limit') limit?: string,
  ) {
    return this.svc.listPending(user.tenantId, {
      target: target || undefined,
      limit: limit ? parseInt(limit, 10) : 100,
    });
  }

  /** User: list MY pending requests (no admin needed). */
  @Get('mine')
  listMine(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.svc.listMine(
      user.tenantId,
      user.userId,
      limit ? parseInt(limit, 10) : 50,
    );
  }

  /** Admin: review history (approved / denied / expired). */
  @Get('history')
  @UseGuards(AdminGuard)
  listHistory(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('target') target?: string,
    @Query('limit') limit?: string,
  ) {
    const s = status && (ALLOWED_STATUS as string[]).includes(status)
      ? (status as ApprovalStatus)
      : undefined;
    return this.svc.listHistory(user.tenantId, {
      status: s,
      target: target || undefined,
      limit: limit ? parseInt(limit, 10) : 100,
    });
  }

  // ────────── Request creation ──────────

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateRequestDto) {
    return this.svc.create({
      tenantId: user.tenantId,
      target: dto.target,
      payload: dto.payload ?? {},
      requestedById: user.userId,
    });
  }

  // ────────── Maintenance ──────────

  /** Admin: manual sweep (cron does it hourly automatically). */
  @Post('sweep')
  @UseGuards(AdminGuard)
  sweep() {
    return this.svc.sweepExpired();
  }

  // ────────── Review actions (admin only) ──────────
  // Specific verbs first so they don't get swallowed by the /:id catch-all.

  @Post(':id/approve')
  @UseGuards(AdminGuard)
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewDto,
  ) {
    return this.svc.approve(user.tenantId, id, user.userId, dto?.reason);
  }

  @Post(':id/deny')
  @UseGuards(AdminGuard)
  deny(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewDto,
  ) {
    return this.svc.deny(user.tenantId, id, user.userId, dto?.reason);
  }

  // ────────── Generic getter — keep LAST so it doesn't shadow specific routes ──────────

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.get(user.tenantId, id);
  }
}
