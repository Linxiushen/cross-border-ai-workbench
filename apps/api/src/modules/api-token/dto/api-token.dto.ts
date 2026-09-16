import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Recognised scope strings. `*` is a wildcard accepted by every guard checker;
 * the rest are coarse capability gates that line up with how the public SDK
 * is segmented. Anything outside this list is rejected at validation time so
 * we don't quietly mint tokens with typo-scopes that will silently 403 later.
 */
export const KNOWN_SCOPES = [
  '*',
  'agent:converse',
  'agent:read',
  'image:create',
  'image:read',
  'tools:invoke',
  'tools:read',
  'memory:read',
  'memory:write',
  'billing:read',
  'analytics:read',
  'webhook:emit',
  // Grants access to the self-hosted MCP server surface (/mcp/*). Issued to
  // PATs that get plugged into Claude Desktop / Cursor / custom MCP clients.
  'mcp:invoke',
] as const;

export type ApiTokenScope = (typeof KNOWN_SCOPES)[number];

/**
 * Maximum lifetime we'll mint a token for, in days. Hard cap is one year;
 * anything longer should be a dedicated machine account, not a PAT.
 */
export const MAX_TTL_DAYS = 365;

export class CreateApiTokenDto {
  @ApiProperty({
    description: 'Human label so the user can recognise which token does what. Shown in the list view.',
    example: 'github-actions-deploy',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[\w][\w \-./:]*$/, {
    message: 'name may contain letters, digits, space, and . _ - / :',
  })
  name!: string;

  @ApiPropertyOptional({
    description: 'Capability gates. `*` grants full SDK access.',
    isArray: true,
    type: String,
    example: ['agent:converse', 'image:create'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsIn(KNOWN_SCOPES as readonly string[], { each: true })
  scopes?: ApiTokenScope[];

  @ApiPropertyOptional({
    description: 'Days until expiry. Omit for a non-expiring token.',
    minimum: 1,
    maximum: MAX_TTL_DAYS,
    example: 90,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_TTL_DAYS)
  ttlDays?: number;
}

/**
 * Returned on create + rotate. `token` is the only chance the client gets at
 * the plaintext — list/get never expose it again.
 */
export class CreatedApiTokenDto {
  @ApiProperty({ description: 'PAT row id' })
  id!: string;

  @ApiProperty({
    description: 'Plaintext token. Format: npat_<prefix>_<32 hex>. Store immediately — server retains only sha256.',
    example: 'npat_a1b2c3d4_0123456789abcdef0123456789abcdef',
  })
  token!: string;

  @ApiProperty({ description: 'Short display prefix; safe to render in lists.' })
  prefix!: string;

  @ApiProperty({ description: 'Last 4 chars of the plaintext suffix; safe to render in lists.' })
  last4!: string;

  @ApiProperty({ isArray: true, type: String })
  scopes!: string[];

  @ApiProperty({ description: 'Token label.' })
  name!: string;

  @ApiPropertyOptional({ description: 'ISO timestamp; null if no expiry.' })
  expiresAt!: string | null;

  @ApiProperty({ description: 'ISO timestamp.' })
  createdAt!: string;
}

/**
 * Listing / detail shape — no plaintext, only safe display fields.
 */
export class ApiTokenSummaryDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() prefix!: string;
  @ApiProperty({ description: 'Last 4 hex chars of suffix.' })
  last4!: string;
  @ApiProperty({ isArray: true, type: String })
  scopes!: string[];
  @ApiPropertyOptional() lastUsedAt!: string | null;
  @ApiPropertyOptional() expiresAt!: string | null;
  @ApiPropertyOptional() revokedAt!: string | null;
  @ApiProperty() createdAt!: string;
  /** Convenience: server-side derived state so the UI doesn't recompute. */
  @ApiProperty({ enum: ['active', 'expired', 'revoked'] })
  status!: 'active' | 'expired' | 'revoked';
}
