import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ApiTokenService } from './api-token.service';
import {
  ApiTokenSummaryDto,
  CreateApiTokenDto,
  CreatedApiTokenDto,
  KNOWN_SCOPES,
} from './dto/api-token.dto';

/**
 * Personal Access Token management.
 *
 * Authn: every route is JWT-protected. PATs themselves never authenticate
 * against this controller — that's the SDK/CLI's job, via ApiTokenGuard.
 *
 * Authz: a user can only see / mutate their own tokens. Cross-tenant /
 * cross-user listing is gated behind AdminGuard on the /admin/* siblings.
 *
 * Route ordering: every static path (`scopes`, `admin/all`) is declared
 * BEFORE any `:id` parameterised path so Nest's matcher doesn't shadow them.
 */
@ApiTags('api-tokens')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('api-tokens')
export class ApiTokenController {
  constructor(private readonly tokens: ApiTokenService) {}

  // ─── static routes first ────────────────────────────────────────────

  /**
   * Surface the catalogue of accepted scope strings so the frontend can render
   * the checklist without hard-coding it. Cheap, public-to-logged-in-users.
   */
  @Get('scopes')
  @ApiOperation({ summary: 'List recognised PAT scope strings.' })
  listScopes() {
    return {
      scopes: KNOWN_SCOPES.map((s) => ({
        value: s,
        wildcard: s === '*',
        description: scopeDescription(s),
      })),
    };
  }

  /**
   * Admin-only: list PATs across the platform. Used by the Ops console when
   * triaging a leaked-credential report.
   */
  @Get('admin/all')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'Admin: list PATs across all tenants.' })
  adminAll(
    @CurrentUser() user: AuthUser,
    @Query('tenantId') tenantId?: string,
    @Query('limit') limit?: string,
  ) {
    const lim = limit ? Math.min(parseInt(limit, 10) || 100, 500) : 200;
    return this.tokens.adminListAll(user.email, tenantId, lim);
  }

  /**
   * List the caller's own tokens. Returns prefix + last4 only — never plaintext.
   */
  @Get()
  @ApiOperation({ summary: 'List the caller’s personal access tokens.' })
  @ApiResponse({ status: 200, type: ApiTokenSummaryDto, isArray: true })
  list(@CurrentUser() user: AuthUser) {
    return this.tokens.list(user.tenantId, user.userId);
  }

  /**
   * Mint a new PAT. Plaintext is returned exactly ONCE in this response —
   * after that, only prefix + last4 are ever visible. The frontend is
   * responsible for nudging the user to copy it before dismissing the modal.
   */
  @Post()
  @ApiOperation({ summary: 'Create a new personal access token.' })
  @ApiResponse({ status: 201, type: CreatedApiTokenDto })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateApiTokenDto) {
    return this.tokens.generate(user.tenantId, user.userId, dto);
  }

  // ─── parameterised routes last ──────────────────────────────────────

  /**
   * Rotate: revoke the existing row and mint a fresh one carrying the same
   * name + scopes + TTL semantics. The response shape matches POST / so the
   * frontend can re-use its "copy once" modal verbatim.
   */
  @Post(':id/rotate')
  @ApiOperation({ summary: 'Revoke and re-issue a token with the same configuration.' })
  @ApiResponse({ status: 201, type: CreatedApiTokenDto })
  rotate(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.tokens.rotate(user.tenantId, user.userId, id);
  }

  /**
   * Soft delete — revokedAt is stamped, the row stays for audit history.
   */
  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke a personal access token.' })
  revoke(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.tokens.revoke(user.tenantId, user.userId, id);
  }
}

/**
 * Plain-English descriptions for the create UI. Kept here (not in the DTO)
 * because they're rendering hints, not validation rules.
 */
function scopeDescription(scope: string): string {
  switch (scope) {
    case '*':
      return 'Full access — equivalent to a logged-in browser session.';
    case 'agent:converse':
      return 'Start agent conversations and stream replies.';
    case 'agent:read':
      return 'Read conversation history.';
    case 'image:create':
      return 'Submit image generation jobs.';
    case 'image:read':
      return 'Read job status & results.';
    case 'tools:invoke':
      return 'Call tool endpoints directly.';
    case 'tools:read':
      return 'List available tools and their schemas.';
    case 'memory:read':
      return 'Read long-term memory entries.';
    case 'memory:write':
      return 'Create / update / delete memory entries.';
    case 'billing:read':
      return 'Read credit balance and ledger.';
    case 'analytics:read':
      return 'Read analytics summaries and trends.';
    case 'webhook:emit':
      return 'Emit webhook events from external systems.';
    case 'mcp:invoke':
      return 'Plug into the Neptune MCP server from Claude Desktop, Cursor, or any MCP-compatible client.';
    default:
      return scope;
  }
}
