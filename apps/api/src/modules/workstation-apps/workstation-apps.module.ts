import { Module } from '@nestjs/common';
import { WorkstationAppsController } from './workstation-apps.controller';
import { WorkstationAppsService } from './workstation-apps.service';
import { MiaodaBridgeService } from './miaoda-bridge.service';
import { WorkstationProjectsModule } from '../workstation-projects/workstation-projects.module';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

@Module({ imports: [WorkstationProjectsModule, ModelGatewayModule], controllers: [WorkstationAppsController], providers: [WorkstationAppsService, MiaodaBridgeService], exports: [WorkstationAppsService] })
export class WorkstationAppsModule {}
