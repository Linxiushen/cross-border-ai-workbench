import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PresenceGateway } from './presence.gateway';
import { ResourcePresenceController } from './resource-presence.controller';
import { ResourcePresenceService } from './resource-presence.service';
import { PrismaModule } from '../../common/prisma.module';

@Module({
  imports: [
    PrismaModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    }),
  ],
  controllers: [ResourcePresenceController],
  providers: [PresenceGateway, ResourcePresenceService],
  exports: [PresenceGateway, ResourcePresenceService],
})
export class PresenceModule {}
