import { Body, Controller, Get, OnModuleInit, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { EvalService } from './eval.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class CreateDatasetDto {
  @IsString() name!: string;
  @IsOptional() @IsString() description?: string;
  @IsArray() cases!: any[];
}

class RunDto {
  @IsString() @IsNotEmpty() datasetId!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) connectionId!: string;
  @IsOptional() @IsString() @MaxLength(200) modelId?: string;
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
    return this.evalSvc.createDataset({ name: dto.name, description: dto.description, cases: dto.cases, tenantId: user.tenantId });
  }

  @Post('run')
  async run(@CurrentUser() user: AuthUser, @Body() dto: RunDto, @Res({ passthrough: true }) res: Response) {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort(new Error('评测请求已取消'));
    res.once('close', abort);
    try {
      return await this.evalSvc.run({ tenantId: user.tenantId, userId: user.userId, datasetId: dto.datasetId,
        connectionId: dto.connectionId, modelId: dto.modelId, signal: ctrl.signal });
    } finally { res.off('close', abort); }
  }

  @Get('runs')
  runs(@CurrentUser() user: AuthUser) {
    return this.evalSvc.listRuns(user.tenantId);
  }

  @Get('runs/:id')
  getRun(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.evalSvc.getRun(user.tenantId, id);
  }

  @Get('datasets/:id/regression')
  regression(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.evalSvc.detectRegression(user.tenantId, id);
  }
}
