import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthUser } from '../../common/current-user.decorator';
import { env } from '../../common/env';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // Use the validated secret (env() hard-fails at boot if JWT_SECRET is unset/<16
      // chars). NEVER fall back to a public literal — that would allow token forgery.
      secretOrKey: env().JWT_SECRET,
      algorithms: ['HS256'],
    });
  }

  async validate(payload: any): Promise<AuthUser> {
    if (
      !payload || typeof payload !== 'object' ||
      (payload.type !== undefined && payload.type !== 'access') ||
      ![payload.sub, payload.tenant_id, payload.email].every((value) => typeof value === 'string' && value.trim().length > 0)
    ) {
      throw new UnauthorizedException('Invalid access token');
    }
    return {
      userId: payload.sub,
      tenantId: payload.tenant_id,
      email: payload.email,
    };
  }
}
