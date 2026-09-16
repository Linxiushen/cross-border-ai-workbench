import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTokenService } from '../modules/api-token/api-token.service';

/**
 * McpPatGuard — gate for the standards-compliant MCP server endpoints.
 *
 * Why a dedicated guard (instead of reusing ApiTokenGuard)?
 *   - The MCP endpoints under /mcp/* are meant to be plugged into third-party
 *     hosts (Claude Desktop, Cursor, custom agents). We need ONE explicit
 *     capability gate: `mcp:invoke`. Composing ApiTokenGuard + @RequireScopes
 *     elsewhere would work, but every /mcp/* route would have to remember the
 *     decorator. Centralising the rule here removes that footgun.
 *   - We also stash the resolved token id + client name (if the host sent
 *     `X-Mcp-Client`) on req for the service to log a McpServerSession row.
 *
 * Accepts: `Authorization: Token <npat_…>`  or  `Authorization: Bearer <npat_…>`
 *   — mirrors ApiTokenGuard's lenient parsing because some MCP hosts only
 *     emit Bearer headers and we don't want to gatekeep on header style.
 *
 * Required scope: `mcp:invoke` or the `*` wildcard.
 *
 * NOTE: This guard does NOT participate in JWT fallback. PAT-only is the point.
 */

export const MCP_PUBLIC_KEY = 'mcpPublic';

/**
 * Mark a /mcp/* route as **public** (no PAT required). Used for OAuth
 * discovery-style endpoints if we ever add them; right now nothing on /mcp/*
 * is public — we keep the decorator wired so future additions don't have to
 * re-plumb the guard.
 */
export const McpPublic = () => SetMetadata(MCP_PUBLIC_KEY, true);

const MCP_INVOKE_SCOPE = 'mcp:invoke';

@Injectable()
export class McpPatGuard implements CanActivate {
  private readonly logger = new Logger(McpPatGuard.name);

  constructor(
    private readonly tokens: ApiTokenService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(MCP_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization || req.headers?.Authorization;
    if (!header || typeof header !== 'string') {
      throw new UnauthorizedException('missing Authorization header (expected `Token <pat>`)');
    }
    const match = header.match(/^(Token|Bearer)\s+(\S+)$/i);
    if (!match) {
      throw new UnauthorizedException('malformed Authorization header');
    }
    const raw = match[2];
    if (!raw.startsWith('npat_')) {
      // If a JWT slips in, fail cleanly — MCP endpoints are PAT-only.
      throw new UnauthorizedException('MCP endpoints require a personal access token');
    }

    const verified = await this.tokens.verifyForRequest(raw);

    const matched = this.tokens.hasScope(verified.scopes, [MCP_INVOKE_SCOPE]);
    if (!matched) {
      this.logger.warn(
        `PAT ${verified.id} blocked from /mcp/*; scopes=${verified.scopes.join(',')}`,
      );
      throw new UnauthorizedException(
        `token missing required scope (need: ${MCP_INVOKE_SCOPE})`,
      );
    }

    // Hosts can identify themselves via an optional advisory header so we can
    // surface "claude-desktop / cursor / my-agent" in the recent-sessions UI.
    // It's untrusted user input — sanitise length, never trust it for auth.
    const rawClient = req.headers?.['x-mcp-client'];
    const clientName: string | undefined =
      typeof rawClient === 'string' && rawClient.length > 0
        ? rawClient.slice(0, 80).replace(/[^\w.\-: /]/g, '')
        : undefined;

    const ip =
      req.headers?.['x-forwarded-for']?.toString().split(',')[0]?.trim() ||
      req.ip ||
      req.connection?.remoteAddress ||
      undefined;

    req.user = {
      userId: verified.userId,
      tenantId: verified.tenantId,
      email: verified.email,
      auth: 'pat',
      patId: verified.id,
      patScope: matched,
      patScopes: verified.scopes,
    };
    req.mcpContext = {
      tokenId: verified.id,
      tenantId: verified.tenantId,
      userId: verified.userId,
      clientName,
      ip: typeof ip === 'string' ? ip.slice(0, 64) : undefined,
      scopes: verified.scopes,
    };

    return true;
  }
}
