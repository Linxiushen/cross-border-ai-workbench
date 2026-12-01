import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { SsoController } from './sso.controller';
import { SsoAdminController } from './sso-admin.controller';
import { SsoService } from './sso.service';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

@Module({
  imports: [
    ModelGatewayModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    }),
  ],
  controllers: [SsoController, SsoAdminController],
  providers: [SsoService],
})
export class SsoModule {}
