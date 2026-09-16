import { IsObject, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * The A2A protocol envelopes a single "message" with a content block — Google's
 * reference docs show `content.type === 'text'` as the lingua franca; richer
 * content kinds (file, image, structured) are reserved for later. We keep the
 * shape open via the `type` discriminator so we don't have to break clients
 * later, but accept only `text` for now and reject the rest with a 400.
 */
export class A2aMessageContentDto {
  @IsString()
  @MaxLength(32)
  type!: string; // currently must be 'text'

  @IsOptional()
  @IsString()
  @MaxLength(64_000)
  text?: string;
}

export class A2aSendMessageDto {
  /**
   * Client-supplied request id. We echo it back on the response — A2A clients
   * use this to correlate fire-and-forget calls with the eventual reply.
   * Optional because the simplest clients (curl smoke tests) won't bother.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  messageId?: string;

  /**
   * If omitted, a brand-new session is started. Clients that want a multi-turn
   * conversation pass the id returned in the prior reply.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  sessionId?: string;

  /**
   * Caller's logical agent identity (e.g. "vertex.ai/agents/scout-7b"). Recorded
   * for audit so the tenant can see which external agent is hitting them. The
   * protocol calls this `agent` in the envelope; we accept either.
   */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  agent?: string;

  @IsObject()
  @ValidateNested()
  @Type(() => A2aMessageContentDto)
  content!: A2aMessageContentDto;
}
