import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString } from 'class-validator';
import { WorkflowService, WorkflowGraph } from './workflow.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

class CreateWorkflowDto {
  @IsString() name!: string;
  @IsOptional() @IsString() description?: string;
  @IsObject() graph!: WorkflowGraph;
}

class UpdateWorkflowDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsObject() graph?: WorkflowGraph;
}

@ApiTags('workflow')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflows')
export class WorkflowController {
  constructor(private readonly wf: WorkflowService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.wf.list(user.tenantId);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.wf.get(user.tenantId, id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWorkflowDto) {
    return this.wf.create({
      tenantId: user.tenantId,
      userId: user.userId,
      name: dto.name,
      description: dto.description,
      graph: dto.graph,
    });
  }

  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateWorkflowDto) {
    return this.wf.update(user.tenantId, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.wf.remove(user.tenantId, id);
  }

  @Post(':id/execute')
  execute(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.wf.execute(user.tenantId, user.userId, id);
  }
}
