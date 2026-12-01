import { Module } from '@nestjs/common';
import { WorkstationProjectsController } from './workstation-projects.controller';
import { WorkstationProjectsService } from './workstation-projects.service';

@Module({ controllers: [WorkstationProjectsController], providers: [WorkstationProjectsService], exports: [WorkstationProjectsService] })
export class WorkstationProjectsModule {}
