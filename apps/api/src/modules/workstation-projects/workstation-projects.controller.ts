import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser } from '../../common/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateWorkstationArtifactDto, CreateWorkstationProjectDto, CreateWorkstationTaskDto, ReviewWorkstationArtifactDto, UpdateWorkstationProjectDto, UpdateWorkstationTaskDto, VersionDto } from './workstation-projects.dto';
import { WorkstationProjectsService } from './workstation-projects.service';

@ApiTags('workstation-projects')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workstation')
export class WorkstationProjectsController {
  constructor(private readonly service: WorkstationProjectsService) {}
  @Get('projects') list(@CurrentUser() user: AuthUser) { return this.service.listProjects(user.tenantId, user.userId); }
  @Post('projects') create(@CurrentUser() user: AuthUser, @Body() dto: CreateWorkstationProjectDto) { return this.service.createProject(user.tenantId, user.userId, dto); }
  @Get('projects/:id') getProject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.getProject(user.tenantId, user.userId, id); }
  @Patch('projects/:id') updateProject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWorkstationProjectDto) { return this.service.updateProject(user.tenantId, user.userId, id, dto); }
  @Post('projects/:id/tasks') createTask(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateWorkstationTaskDto) { return this.service.createTask(user.tenantId, user.userId, id, dto); }
  @Get('tasks') tasks(@CurrentUser() user: AuthUser) { return this.service.listTasks(user.tenantId, user.userId); }
  @Get('tasks/:id') task(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.getTask(user.tenantId, user.userId, id); }
  @Get('tasks/:id/activity')
  @Header('Cache-Control', 'private, no-store')
  activity(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.getTaskActivity(user.tenantId, user.userId, id); }
  @Patch('tasks/:id') updateTask(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWorkstationTaskDto) { return this.service.updateTask(user.tenantId, user.userId, id, dto); }
  @Post('tasks/:id/confirm-plan') confirmPlan(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VersionDto) { return this.service.confirmPlan(user.tenantId, user.userId, id, dto.expectedVersion); }
  @Get('tasks/:id/artifacts') artifacts(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.listArtifacts(user.tenantId, user.userId, id); }
  @Post('tasks/:id/artifacts') createArtifact(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateWorkstationArtifactDto) { return this.service.createArtifact(user.tenantId, user.userId, id, dto); }
  @Post('tasks/:id/artifacts/:artifactId/review') review(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('artifactId', ParseUUIDPipe) artifactId: string, @Body() dto: ReviewWorkstationArtifactDto) { return this.service.reviewArtifact(user.tenantId, user.userId, id, artifactId, dto); }
  @Get('tasks/:id/export') async export(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('format') format = 'markdown', @Res() response: Response) {
    const result = await this.service.exportTask(user.tenantId, user.userId, id, format);
    response.setHeader('Content-Type', result.mimeType);
    response.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    response.send(result.content);
  }
}
