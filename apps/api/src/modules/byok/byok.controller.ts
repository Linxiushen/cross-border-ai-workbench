import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ByokService, BYOK_PROVIDERS, ByokProvider } from './byok.service';

/**
 * Bring-Your-Own-Key controller — tenant-scoped CRUD for LLM provider keys.
 *
 * Authn: every route is JWT-protected. We do NOT accept PATs here: rotating a
 * BYOK key is a high-risk operation that should always be tied to a real
 * browser session and an admin's MFA — not a long-lived bearer.
 *
 * Authz: every query is scoped to the caller's `tenantId`. There is no admin
 * cross-tenant view in this controller — if Ops needs to inspect a customer's
 * BYOK setup we make them assume that tenant explicitly.
 *
 * Route ordering: static paths (`/providers`) are declared BEFORE any `:id`
 * parameterised path so Nest's router doesn't match `providers` against the
 * UUID-typed `:id` pipe and 400.
 *
 * Response shape: the plaintext API key NEVER appears in any response from
 * this controller. List / get always return `apiKeyMasked` (last 4 chars
 * after a fixed prefix). The frontend gets enough to render a "sk-ant-…xxxx"
 * disambiguator but cannot reconstruct the secret.
 */
@ApiTags('byok')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('byok')
export class ByokController {
  constructor(private readonly svc: ByokService) {}

  // ─── static routes first ────────────────────────────────────────────

  /**
   * Catalogue of supported providers. Powers the "add provider" dropdown in
   * the UI without hard-coding the list there.
   */
  @Get('providers')
  @ApiOperation({ summary: 'List supported LLM provider identifiers.' })
  listProviders() {
    return {
      providers: BYOK_PROVIDERS.map((p) => ({
        value: p,
        label: providerLabel(p),
        keyPattern: providerKeyPattern(p),
        defaultBaseUrl: providerDefaultBaseUrl(p),
      })),
    };
  }

  /**
   * List configured keys for the caller's tenant. Returns ONLY the masked
   * prefix + metadata; the plaintext key never leaves the server here.
   */
  @Get()
  @ApiOperation({ summary: 'List the tenant’s configured BYOK entries.' })
  list(@CurrentUser() user: AuthUser) {
    return this.svc.list(user.tenantId);
  }

  /**
   * Create a new BYOK entry. The body's `apiKey` is encrypted server-side
   * with AES-256-GCM under the server master key. We allow at most one entry
   * per (tenant, provider) — re-issuing requires PUT to overwrite.
   */
  @Post()
  @ApiOperation({ summary: 'Add a BYOK entry for a provider.' })
  create(
    @CurrentUser() user: AuthUser,
    @Body()
    dto: {
      provider: ByokProvider;
      apiKey: string;
      baseUrlOverride?: string;
      modelOverride?: string;
    },
  ) {
    assertProvider(dto?.provider);
    assertKey(dto?.apiKey);
    return this.svc.create(user.tenantId, user.userId, dto);
  }

  // ─── parameterised routes last ──────────────────────────────────────

  /**
   * Update an existing entry. `apiKey` is optional — if omitted, the stored
   * encrypted blob is preserved (so the user can just flip enabled / change
   * the base URL without re-typing the secret).
   */
  @Put(':id')
  @ApiOperation({ summary: 'Update a BYOK entry.' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body()
    dto: {
      apiKey?: string;
      baseUrlOverride?: string | null;
      modelOverride?: string | null;
      enabled?: boolean;
    },
  ) {
    if (dto?.apiKey !== undefined) assertKey(dto.apiKey);
    return this.svc.update(user.tenantId, id, dto);
  }

  /**
   * Hard delete — there's no audit value in keeping a row whose secret was
   * never exposed plaintext to begin with. The model is uniquely indexed by
   * (tenantId, provider), so soft-delete would also block re-adding the same
   * provider without admin gymnastics.
   */
  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete a BYOK entry.' })
  remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.remove(user.tenantId, id);
  }

  /**
   * Probe the stored key against the provider's API. Updates `lastTestedAt`
   * and `testStatus` on the row so the list view can show a freshness badge.
   *
   * We deliberately use a cheap, idempotent endpoint per provider (Anthropic:
   * GET /v1/models; OpenAI: GET /v1/models; DeepSeek: GET /v1/models; Gemini:
   * GET /v1/models) so a "test" press costs $0 and doesn't pollute usage logs.
   */
  @Post(':id/test')
  @ApiOperation({ summary: 'Test a stored BYOK entry against its provider.' })
  test(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.test(user.tenantId, id);
  }
}

/* ─────────────────────────── helpers ─────────────────────────── */

function assertProvider(p: unknown): asserts p is ByokProvider {
  if (typeof p !== 'string' || !(BYOK_PROVIDERS as readonly string[]).includes(p)) {
    throw new BadRequestException(
      `provider must be one of: ${BYOK_PROVIDERS.join(', ')}`,
    );
  }
}

function assertKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.length < 8 || key.length > 4096) {
    throw new BadRequestException('apiKey must be a string between 8 and 4096 chars');
  }
}

function providerLabel(p: ByokProvider): string {
  switch (p) {
    case 'anthropic':
      return 'Anthropic';
    case 'openai':
      return 'OpenAI';
    case 'deepseek':
      return 'DeepSeek';
    case 'gemini':
      return 'Google Gemini';
  }
}

function providerKeyPattern(p: ByokProvider): string {
  // Rendered as a placeholder in the frontend input — purely advisory; we do
  // not enforce these patterns server-side because providers do occasionally
  // change their key prefix conventions (e.g. OpenAI's "sk-" → "sk-proj-").
  switch (p) {
    case 'anthropic':
      return 'sk-ant-…';
    case 'openai':
      return 'sk-… or sk-proj-…';
    case 'deepseek':
      return 'sk-…';
    case 'gemini':
      return 'AIza…';
  }
}

function providerDefaultBaseUrl(p: ByokProvider): string {
  switch (p) {
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'openai':
      return 'https://api.openai.com';
    case 'deepseek':
      return 'https://api.deepseek.com';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com';
  }
}
