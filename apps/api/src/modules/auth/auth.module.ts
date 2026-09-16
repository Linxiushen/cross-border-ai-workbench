import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { BillingModule } from '../billing/billing.module';
import { InviteModule } from '../invite/invite.module';
import { env } from '../../common/env';

@Module({
  imports: [
    PassportModule,
    JwtModule.register({
      // Validated secret (boot fails if unset) — no public-literal fallback.
      secret: env().JWT_SECRET,
      signOptions: { expiresIn: process.env.JWT_ACCESS_TTL || '15m' },
    }),
    BillingModule,
    InviteModule,
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy],
  exports: [AuthService, JwtStrategy],
})
export class AuthModule {}
