import { Module } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma.module';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';
import { InformationController } from './information.controller';
import { InformationFetchService } from './information-fetch.service';
import { InformationService } from './information.service';

@Module({ imports: [PrismaModule, ModelGatewayModule], controllers: [InformationController], providers: [InformationService, InformationFetchService] })
export class InformationModule {}
