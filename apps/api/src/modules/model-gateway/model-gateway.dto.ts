import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class ModelCapabilityConfigDto {
  @IsString() @MinLength(1) @MaxLength(200) modelId!: string;
  @IsOptional() @IsBoolean() toolCalling?: boolean;
  @IsOptional() @IsBoolean() vision?: boolean;
  @IsOptional() @IsInt() @Min(2048) @Max(2_000_000) contextWindowTokens?: number;
  @IsOptional() @IsInt() @Min(128) @Max(2_000_000) maxInputTokens?: number;
  @IsOptional() @IsInt() @Min(128) @Max(2_000_000) maxOutputTokens?: number;
  @IsOptional() @IsIn(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  @IsOptional() @IsBoolean() enableThinking?: boolean;
  @IsOptional() @IsBoolean() supportsTemperature?: boolean;
  @IsOptional() @IsIn(['max_tokens', 'max_completion_tokens']) outputTokenParameter?: 'max_tokens' | 'max_completion_tokens';
}

export const GATEWAY_PROTOCOLS = ['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const;
export type GatewayProtocol = (typeof GATEWAY_PROTOCOLS)[number];

export class CreateModelConnectionDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsString() @MinLength(1) @MaxLength(80) source!: string;
  @IsIn(GATEWAY_PROTOCOLS) protocol!: GatewayProtocol;
  @IsString() @MaxLength(2048) baseUrl!: string;
  @IsOptional() @IsString() @MaxLength(4096) apiKey?: string;
  @IsOptional() @IsString() @MaxLength(200) defaultModel?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => ModelCapabilityConfigDto) modelConfigs?: ModelCapabilityConfigDto[];
}

export class UpdateModelConnectionDto {
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(80) source?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsIn(GATEWAY_PROTOCOLS) protocol?: GatewayProtocol;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(2048) baseUrl?: string;
  @IsOptional() @IsString() @MaxLength(4096) apiKey?: string | null;
  @IsOptional() @IsString() @MaxLength(200) defaultModel?: string | null;
  @ValidateIf((_object, value) => value !== undefined) @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => ModelCapabilityConfigDto) modelConfigs?: ModelCapabilityConfigDto[];
}

export class TestModelConnectionDto {
  @IsOptional() @IsString() @MaxLength(200) modelId?: string;
  @IsOptional() @IsBoolean() toolCalling?: boolean;
}
