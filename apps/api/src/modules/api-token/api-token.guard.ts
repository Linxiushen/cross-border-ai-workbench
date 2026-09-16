import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTokenService } from './api-token.service';

/**
 * Metadata key used by @RequireScopes(...) — guard reads it via Reflector to
 * find which capability the route demands. Routes that omit the decorator are
 * treated as scope-agnostic and just require any valid PAT.
 */
export const PAT_SCOPES_KEY = 'patRequiredScopes';

/**
 * Annotate a route or controller with the scope(s) it needs. ANY-of semantics:
 * if the PAT carries any one of the listed scopes (or the `*` wildcard) the
 * request is allowed.
 *
 *   @RequireScopes('image:create')
 *   @Post('jobs')  …
 */
export const RequireScopes = (...scopes: string[]) => SetMetadata(PAT_SCOPES_KEY, scopes);

/**
 * ApiTokenGuard — accepts `Authorization: Token <npat_…>` headers as an
 * alternative to JWT bearer auth. Intended use:
 *
 *   @UseGuards(ApiTokenGuard)
 *   @RequireScopes('agent:converse')
 *   @Post('converse')
 *
 * Sets `req.user` to the same shape JWT strategy produces — `{ userId,
 * tenantId, email }` — plus a `patScope` hint and an `auth` discriminator
 * (`'pat'`) so downstream code (audit logging, billing attribution) can tell
 * how the request was authenticated.
 *
 * NOTE: this guard does NOT fall through to JWT. If you want either-or auth,
 * compose with a meta-guard (e.g. JwtOrPatGuard) — not done here because the
 * controllers that mount this guard are SDK-facing and JWT would be the
 * accidental backdoor, not the desired one.
 */
@Injectable()
export class ApiTokenGuard implements CanActivate {
  private readonly logger = new Logger(ApiTokenGuard.name);

  constructor(
    private readonly tokens: ApiTokenService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization || req.headers?.Authorization;
    if (!header || typeof header !== 'string') {
      throw new UnauthorizedException('missing Authorization header');
    }
    // Accept "Token <…>" (preferred for SDK, mirrors GitHub / GitLab usage)
    // and also "Bearer npat_…" so users who already wired Bearer machinery
    // can switch without re-plumbing — the prefix tag still discriminates.
    const match = header.match(/^(Token|Bearer)\s+(\S+)$/i);
    if (!match) throw new UnauthorizedException('malformed Authorization header');
    const raw = match[2];
    // If someone passes a JWT to this guard we want a clean 401 rather than a
    // confusing parse error from the PAT verifier.
    if (!raw.startsWith('npat_')) {
      throw new UnauthorizedException('expected a personal access token');
    }

    const verified = await this.tokens.verifyForRequest(raw);

    const required: string[] | undefined =
      this.reflector.getAllAndOverride<string[]>(PAT_SCOPES_KEY, [
        ctx.getHandler(),
        ctx.getClass(),
      ]) ?? undefined;

    let matchedScope: string | null = null;
    if (required && required.length > 0) {
      matchedScope = this.tokens.hasScope(verified.scopes, required);
      if (!matchedScope) {
        this.logger.warn(
          `PAT ${verified.id} missing scope. needed=${required.join(',')} had=${verified.scopes.join(',')}`,
        );
        throw new UnauthorizedException(
          `token missing required scope (one of: ${required.join(', ')})`,
        );
      }
    } else {
      // No scope requirement on this route — record what was offered so
      // downstream observability still sees something useful.
      matchedScope = verified.scopes[0] ?? '*';
    }

    // Shape the user object so downstream @CurrentUser() decorators continue
    // to work without branching on auth method. The extra fields are additive.
    req.user = {
      userId: verified.userId,
      tenantId: verified.tenantId,
      email: verified.email,
      auth: 'pat',
      patId: verified.id,
      patScope: matchedScope,
      patScopes: verified.scopes,
    };

    return true;
  }
}
