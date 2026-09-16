import { Body, Controller, Get, OnModuleInit, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { EvalService } from './eval.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class CreateDatasetDto {
  @IsString() name!: string;
  @IsOptional() @IsString() description?: string;
  @IsArray() cases!: any[];
}

class RunDto {
  @IsString() datasetId!: string;
}

@ApiTags('eval')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('eval')
export class EvalController implements OnModuleInit {
  constructor(private readonly evalSvc: EvalService) {}

  async onModuleInit() {
    await this.evalSvc.ensureBuiltins();
  }

  @Get('datasets')
  list(@CurrentUser() user: AuthUser) {
    return this.evalSvc.listDatasets(user.tenantId);
  }

  @Post('datasets')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateDatasetDto) {
    return this.evalSvc.createDataset({ tenantId: user.tenantId, ...dto });
  }

  @Post('run')
  run(@CurrentUser() user: AuthUser, @Body() dto: RunDto) {
    return this.evalSvc.run({ tenantId: user.tenantId, userId: user.userId, datasetId: dto.datasetId });
  }

  @Get('runs')
  runs(@CurrentUser() user: AuthUser) {
    return this.evalSvc.listRuns(user.tenantId);
  }

  @Get('runs/:id')
  getRun(@Param('id') id: string) {
    return this.evalSvc.getRun(id);
  }

  @Get('datasets/:id/regression')
  regression(@Param('id') id: string) {
    return this.evalSvc.detectRegression(id);
  }
}
